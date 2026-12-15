import { and, count, eq, sum } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { appliedRowCount, customerStats } from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import {
  buildCustomerStatsRecomputeForOrderStatement,
  COUNTABLE_ORDER_SQL,
  customerStatsOrder,
  customerStatsOrderAggregatesForCustomerSql,
  ORDER_NET_CONTRIBUTION_SQL,
} from "@edgecart/commerce-core/customer-stats-sql";

/**
 * Materialized per-customer order aggregates.
 *
 * Every write derives its amounts and the customer's store from the order row
 * inside SQLite, so a checkout/cancel/edit/refund hook can share the same D1
 * batch as the order or money write and still see the row the batch just
 * wrote. `total_spent` is net spend in the store's default currency: each
 * countable order contributes its latest total minus succeeded payment
 * refunds (the collection counter) and manual return/claim/exchange refunds,
 * clamped at zero per order. Non-default-currency orders still count toward
 * `orders_count`, but contribute zero spend.
 */

export interface CustomerStatsDTO {
  storeId: string;
  customerId: string;
  ordersCount: number;
  totalSpent: number;
  firstOrderAt: string | null;
  lastOrderAt: string | null;
  updatedAt: string | null;
}

export interface RebuildCustomerStatsResult {
  /** Customer rows materialized for the store. */
  customers: number;
  /** Orders counted across those rows. */
  orders: number;
}

/** Canonical countable-order status exclusions for the target-order guard. */
const EXCLUDED_ORDER_STATUSES = sql`('canceled', 'draft')`;

const DEFAULT_CURRENCY_SQL = (storeId: string) => sql`(
  select sc.currency_code
  from store_currency sc
  where sc.store_id = ${storeId} and sc.is_default = 1
  limit 1
)`;

/**
 * The selected order's customer must live in the same store.
 */
const ORDER_CUSTOMER_OWNED_BY_ID_SQL = (storeId: string, orderId: string) => sql`exists (
  select 1
  from "order" o
  join customer c on c.id = o.customer_id and c.store_id = o.store_id
  where o.id = ${orderId} and o.store_id = ${storeId}
)`;

/**
 * Zero-defaulted stats for one customer. A missing row means the customer has
 * no countable orders yet, not an error.
 */
export async function getCustomerStats(
  db: CommerceDatabase,
  storeId: string,
  customerId: string
): Promise<CustomerStatsDTO> {
  const [row] = await db
    .select()
    .from(customerStats)
    .where(
      and(
        eq(customerStats.storeId, storeId),
        eq(customerStats.customerId, customerId)
      )
    )
    .limit(1);

  if (!row) {
    return {
      storeId,
      customerId,
      ordersCount: 0,
      totalSpent: 0,
      firstOrderAt: null,
      lastOrderAt: null,
      updatedAt: null,
    };
  }

  return {
    storeId: row.storeId,
    customerId: row.customerId,
    ordersCount: row.ordersCount,
    totalSpent: row.totalSpent,
    firstOrderAt: row.firstOrderAt?.toISOString() ?? null,
    lastOrderAt: row.lastOrderAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Statement that records one countable order without double-counting.
 *
 * Instead of adding an order's contribution, it recomputes the target
 * customer's aggregate row from all of their canonical countable orders and
 * upserts those absolute values. Repeating the statement (or running it
 * concurrently) therefore converges on the same row as
 * `rebuildCustomerStatsForStore`, while a single batch still sees the
 * order/summary rows written earlier in the batch.
 *
 * The target-order guard makes non-countable, deleted, guest, and
 * cross-store-customer orders a no-op. The aggregate is bounded to the
 * customer's orders and uses `ix_order_store_customer_created`; the
 * per-version summary lookup uses the order_summary unique index.
 * `updated_at` is written explicitly because the upsert does not run
 * Drizzle's `$onUpdate` hook.
 */
export function buildCustomerStatsRecordStatement(
  db: CommerceDatabase,
  input: { storeId: string; orderId: string }
) {
  const now = new Date();
  const targetCustomer = sql`(
    select t.customer_id
    from "order" t
    join customer c
      on c.id = t.customer_id and c.store_id = t.store_id
    where t.id = ${input.orderId}
      and t.store_id = ${input.storeId}
      and t.customer_id is not null
      and t.deleted_at is null
      and t.canceled_at is null
      and t.status not in ${EXCLUDED_ORDER_STATUSES}
  )`;

  const rows = db
    .select({
      storeId: customerStatsOrder.storeId,
      customerId: sql<string>`${customerStatsOrder.customerId}`.as("customer_id"),
      ordersCount: sql<number>`count(*)`.as("orders_count"),
      totalSpent: sql<number>`coalesce(sum(${ORDER_NET_CONTRIBUTION_SQL}), 0)`.as("total_spent"),
      firstOrderAt: sql<Date>`min(${customerStatsOrder.createdAt})`.as("first_order_at"),
      lastOrderAt: sql<Date>`max(${customerStatsOrder.createdAt})`.as("last_order_at"),
      updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
    })
    .from(customerStatsOrder)
    .where(
      and(
        eq(customerStatsOrder.storeId, input.storeId),
        sql`${customerStatsOrder.customerId} = ${targetCustomer}`,
        COUNTABLE_ORDER_SQL
      )
    )
    .groupBy(customerStatsOrder.storeId, customerStatsOrder.customerId);

  return db
    .insert(customerStats)
    .select(rows)
    .onConflictDoUpdate({
      target: [customerStats.storeId, customerStats.customerId],
      set: {
        ordersCount: sql`excluded.orders_count`,
        totalSpent: sql`excluded.total_spent`,
        firstOrderAt: sql`excluded.first_order_at`,
        lastOrderAt: sql`excluded.last_order_at`,
        updatedAt: now,
      },
    });
}

/**
 * Statement that recomputes one customer's row from their countable orders.
 *
 * Recomputing (instead of subtracting) makes reversals and refund hooks
 * idempotent: a repeated cancel/refund, a delete after cancel, or concurrent
 * hooks cannot move the same amount twice. Call it after the order or money
 * state change in the batch.
 */
export function buildCustomerStatsReverseStatement(
  db: CommerceDatabase,
  input: { storeId: string; orderId: string; fence?: SQL }
) {
  return buildCustomerStatsRecomputeForOrderStatement(db, input);
}

/**
 * Statement that recomputes the target customer's net total after an
 * order-edit or exchange total change. It only runs when the order still
 * exists in the store with the confirmed version, is countable, uses the
 * default currency, and the delta is non-zero. Recomputing from the latest
 * order summary (instead of adding the gross delta) keeps the net value
 * consistent with refunds that happened before or after the total change.
 */
export function buildCustomerStatsTotalAdjustmentStatement(
  db: CommerceDatabase,
  input: {
    storeId: string;
    orderId: string;
    delta: number;
    expectedVersion?: number;
  }
) {
  const expectedVersionSql =
    input.expectedVersion === undefined
      ? sql``
      : sql`and o.version = ${input.expectedVersion}`;
  const aggregates = customerStatsOrderAggregatesForCustomerSql(
    input.storeId
  );

  return db
    .update(customerStats)
    .set({
      totalSpent: aggregates.totalSpent,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(customerStats.storeId, input.storeId),
        sql`${customerStats.customerId} = (
          select o.customer_id from "order" o
          where o.id = ${input.orderId} and o.store_id = ${input.storeId}
        )`,
        ORDER_CUSTOMER_OWNED_BY_ID_SQL(input.storeId, input.orderId),
        sql`${input.delta} <> 0`,
        sql`exists (
          select 1
          from "order" o
          join customer c on c.id = o.customer_id and c.store_id = o.store_id
          where o.id = ${input.orderId}
            and o.store_id = ${input.storeId}
            and o.deleted_at is null
            and o.canceled_at is null
            and o.status in ('pending', 'completed')
            ${expectedVersionSql}
            and o.currency_code = ${DEFAULT_CURRENCY_SQL(input.storeId)}
        )`
      )
    );
}

/** Counts one order into the materialized stats. Returns false when skipped. */
export async function recordCustomerStatsOnOrder(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<boolean> {
  const result = await buildCustomerStatsRecordStatement(db, {
    storeId,
    orderId,
  });
  return appliedRowCount(result) > 0;
}

/** Recomputes one order's contribution; idempotent under repeat cancellation. */
export async function reverseCustomerStatsOnCancel(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<boolean> {
  const result = await buildCustomerStatsReverseStatement(db, {
    storeId,
    orderId,
  });
  return appliedRowCount(result) > 0;
}

/** Recomputes the net total after an edit/exchange (default currency only). */
export async function adjustCustomerStatsOnEdit(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  delta: number,
  options: { expectedVersion?: number } = {}
): Promise<boolean> {
  const result = await buildCustomerStatsTotalAdjustmentStatement(db, {
    storeId,
    orderId,
    delta,
    expectedVersion: options.expectedVersion,
  });
  return appliedRowCount(result) > 0;
}

/**
 * Deletes and recomputes the store's stats from countable orders. Used by the
 * admin rebuild route and by operators after data repair.
 */
export async function rebuildCustomerStatsForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<RebuildCustomerStatsResult> {
  const now = new Date();
  const rows = db
    .select({
      storeId: customerStatsOrder.storeId,
      customerId: sql<string>`${customerStatsOrder.customerId}`.as("customer_id"),
      ordersCount: sql<number>`count(*)`.as("orders_count"),
      totalSpent: sql<number>`coalesce(sum(${ORDER_NET_CONTRIBUTION_SQL}), 0)`.as("total_spent"),
      firstOrderAt: sql<Date>`min(${customerStatsOrder.createdAt})`.as("first_order_at"),
      lastOrderAt: sql<Date>`max(${customerStatsOrder.createdAt})`.as("last_order_at"),
      updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
    })
    .from(customerStatsOrder)
    .where(
      and(
        eq(customerStatsOrder.storeId, storeId),
        sql`${customerStatsOrder.customerId} is not null`,
        COUNTABLE_ORDER_SQL,
        sql`exists (
          select 1 from customer c
          where c.id = ${customerStatsOrder.customerId}
            and c.store_id = ${customerStatsOrder.storeId}
        )`
      )
    )
    .groupBy(customerStatsOrder.storeId, customerStatsOrder.customerId);

  await db.batch([
    db.delete(customerStats).where(eq(customerStats.storeId, storeId)),
    db.insert(customerStats).select(rows),
  ]);

  const [totals] = await db
    .select({
      customers: count(),
      orders: sum(customerStats.ordersCount),
    })
    .from(customerStats)
    .where(eq(customerStats.storeId, storeId));

  return {
    customers: Number(totals?.customers ?? 0),
    orders: Number(totals?.orders ?? 0),
  };
}
