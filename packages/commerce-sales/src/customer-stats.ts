import { and, count, eq, isNull, sum } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { appliedRowCount, customerStats, order } from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";

/**
 * Materialized per-customer order aggregates.
 *
 * Every write derives its amounts and the customer's store from the order row
 * inside SQLite, so a checkout/cancel/edit hook can share the same D1 batch as
 * the order write and still see the row the batch just wrote. `total_spent`
 * only counts orders in the store's default currency; the order count includes
 * every countable order regardless of currency.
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

/** Canonical countable-order predicate: live, not canceled, not draft. */
const EXCLUDED_ORDER_STATUSES = sql`('canceled', 'draft')`;

/**
 * The canonical predicate also checks `canceled_at`: a canceled order can be
 * archived (status `archived`) and must stay out of every aggregate.
 */
const COUNTABLE_ORDER_SQL = sql`${order.deletedAt} is null
  and ${order.canceledAt} is null
  and ${order.status} not in ${EXCLUDED_ORDER_STATUSES}`;

const COUNTABLE_ORDER_ALIAS_SQL = sql`o.deleted_at is null
  and o.canceled_at is null
  and o.status not in ${EXCLUDED_ORDER_STATUSES}`;

const DEFAULT_CURRENCY_SQL = (storeId: string) => sql`(
  select sc.currency_code
  from store_currency sc
  where sc.store_id = ${storeId} and sc.is_default = 1
  limit 1
)`;

/** Correlated contribution used by aggregates over the `o` alias. */
const ALIAS_ORDER_CONTRIBUTION_SQL = sql`case
  when o.currency_code = (
    select sc.currency_code
    from store_currency sc
    where sc.store_id = o.store_id and sc.is_default = 1
    limit 1
  )
    then coalesce((
      select json_extract(os.totals, '$.total')
      from order_summary os
      where os.store_id = o.store_id and os.order_id = o.id
      order by os.version desc
      limit 1
    ), 0)
  else 0
end`;

/** The selected order's customer must live in the same store. */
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
      storeId: order.storeId,
      customerId: sql<string>`${order.customerId}`.as("customer_id"),
      ordersCount: sql<number>`count(*)`.as("orders_count"),
      totalSpent: sql<number>`coalesce(sum(case
        when ${order.currencyCode} = ${DEFAULT_CURRENCY_SQL(input.storeId)}
          then coalesce((
            select json_extract(os.totals, '$.total')
            from order_summary os
            where os.store_id = ${sql`"order"."store_id"`} and os.order_id = ${sql`"order"."id"`}
            order by os.version desc
            limit 1
          ), 0)
        else 0
      end), 0)`.as("total_spent"),
      firstOrderAt: sql<Date>`min(${order.createdAt})`.as("first_order_at"),
      lastOrderAt: sql<Date>`max(${order.createdAt})`.as("last_order_at"),
      updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
    })
    .from(order)
    .where(
      and(
        eq(order.storeId, input.storeId),
        sql`${order.customerId} = ${targetCustomer}`,
        COUNTABLE_ORDER_SQL
      )
    )
    .groupBy(order.storeId, order.customerId);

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
 * Recomputing (instead of subtracting) makes reversals idempotent: a repeated
 * cancel, a delete after cancel, or two cancellations racing cannot subtract
 * the same order twice. Call it after the order state change in the batch.
 */
export function buildCustomerStatsReverseStatement(
  db: CommerceDatabase,
  input: { storeId: string; orderId: string; fence?: SQL }
) {
  const countableOrders = sql`from "order" o
    where o.store_id = ${input.storeId}
      and o.customer_id = customer_stats.customer_id
      and ${COUNTABLE_ORDER_ALIAS_SQL}`;

  return db
    .update(customerStats)
    .set({
      ordersCount: sql`(select count(*) ${countableOrders})`,
      totalSpent: sql`(select coalesce(sum(${ALIAS_ORDER_CONTRIBUTION_SQL}), 0) ${countableOrders})`,
      firstOrderAt: sql`(select min(o.created_at) ${countableOrders})`,
      lastOrderAt: sql`(select max(o.created_at) ${countableOrders})`,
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
        ...(input.fence ? [input.fence] : [])
      )
    );
}

/**
 * Statement that applies an order-edit total delta. It only runs when the
 * order still exists in the store with the confirmed version, is countable,
 * uses the default currency, and the delta is non-zero. This keeps the stats
 * in step with the order UPDATE in the same batch.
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

  return db
    .update(customerStats)
    .set({
      totalSpent: sql`max(0, ${customerStats.totalSpent} + ${input.delta})`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(customerStats.storeId, input.storeId),
        sql`${customerStats.customerId} = (
          select o.customer_id from "order" o
          where o.id = ${input.orderId} and o.store_id = ${input.storeId}
        )`,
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

/** Applies an order total delta (default currency, countable order only). */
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
      storeId: order.storeId,
      customerId: sql<string>`${order.customerId}`.as("customer_id"),
      ordersCount: sql<number>`count(*)`.as("orders_count"),
      totalSpent: sql<number>`coalesce(sum(case
        when ${order.currencyCode} = ${DEFAULT_CURRENCY_SQL(storeId)}
          then coalesce((
            select json_extract(os.totals, '$.total')
            from order_summary os
            where os.store_id = ${sql`"order"."store_id"`} and os.order_id = ${sql`"order"."id"`}
            order by os.version desc
            limit 1
          ), 0)
        else 0
      end), 0)`.as("total_spent"),
      firstOrderAt: sql<Date>`min(${order.createdAt})`.as("first_order_at"),
      lastOrderAt: sql<Date>`max(${order.createdAt})`.as("last_order_at"),
      updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
    })
    .from(order)
    .where(
      and(
        eq(order.storeId, storeId),
        sql`${order.customerId} is not null`,
        COUNTABLE_ORDER_SQL,
        sql`exists (
          select 1 from customer c
          where c.id = ${order.customerId} and c.store_id = ${order.storeId}
        )`
      )
    )
    .groupBy(order.storeId, order.customerId);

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