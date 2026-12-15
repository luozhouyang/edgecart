import { and, count, eq, isNull, sum } from "drizzle-orm";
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

/** Orders that never contribute to customer stats. */
const EXCLUDED_ORDER_STATUSES = sql`('canceled', 'draft')`;

const DEFAULT_CURRENCY_SQL = (storeId: string) => sql`(
  select sc.currency_code
  from store_currency sc
  where sc.store_id = ${storeId} and sc.is_default = 1
  limit 1
)`;

/**
 * The order's latest summary total, gated to the store's default currency.
 * Reading it from the order/summary rows keeps the statement self-contained
 * inside the checkout/cancel batch.
 */
const ORDER_CONTRIBUTION_SQL = (storeId: string, orderId: string) => sql`case
  when (
    select o.currency_code from "order" o
    where o.id = ${orderId} and o.store_id = ${storeId}
  ) = ${DEFAULT_CURRENCY_SQL(storeId)}
    then coalesce((
      select json_extract(os.totals, '$.total')
      from order_summary os
      where os.store_id = ${storeId} and os.order_id = ${orderId}
      order by os.version desc
      limit 1
    ), 0)
  else 0
end`;

/** Correlated contribution used by the rebuild aggregate. */
const CORRELATED_ORDER_CONTRIBUTION_SQL = sql`case
  when ${order.currencyCode} = (
    select sc.currency_code
    from store_currency sc
    where sc.store_id = ${order.storeId} and sc.is_default = 1
    limit 1
  )
    then coalesce((
      select json_extract(os.totals, '$.total')
      from order_summary os
      where os.store_id = ${order.storeId} and os.order_id = ${order.id}
      order by os.version desc
      limit 1
    ), 0)
  else 0
end`;

/** The order row's customer must live in the same store. */
const ORDER_CUSTOMER_OWNED_SQL = sql`exists (
  select 1 from customer c
  where c.id = ${order.customerId} and c.store_id = ${order.storeId}
)`;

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
 * Statement that counts one order once. It selects from `order` so it is
 * safe inside the checkout batch after the order/summary rows were written;
 * guest, draft, canceled, deleted and cross-store-customer orders contribute
 * nothing. `updated_at` is written explicitly because the upsert does not
 * run Drizzle's `$onUpdate` hook.
 */
export function buildCustomerStatsRecordStatement(
  db: CommerceDatabase,
  input: { storeId: string; orderId: string }
) {
  const now = new Date();
  const rows = db
    .select({
      storeId: order.storeId,
      customerId: sql<string>`${order.customerId}`.as("customer_id"),
      ordersCount: sql<number>`1`.as("orders_count"),
      totalSpent: sql<number>`${ORDER_CONTRIBUTION_SQL(input.storeId, input.orderId)}`.as("total_spent"),
      firstOrderAt: order.createdAt,
      lastOrderAt: order.createdAt,
      updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
    })
    .from(order)
    .where(
      and(
        eq(order.id, input.orderId),
        eq(order.storeId, input.storeId),
        sql`${order.customerId} is not null`,
        isNull(order.deletedAt),
        sql`${order.status} not in ${EXCLUDED_ORDER_STATUSES}`,
        ORDER_CUSTOMER_OWNED_SQL
      )
    );

  return db
    .insert(customerStats)
    .select(rows)
    .onConflictDoUpdate({
      target: [customerStats.storeId, customerStats.customerId],
      set: {
        ordersCount: sql`${customerStats.ordersCount} + 1`,
        totalSpent: sql`${customerStats.totalSpent} + excluded.total_spent`,
        firstOrderAt: sql`min(
          coalesce(${customerStats.firstOrderAt}, excluded.first_order_at),
          excluded.first_order_at
        )`,
        lastOrderAt: sql`max(
          coalesce(${customerStats.lastOrderAt}, excluded.last_order_at),
          excluded.last_order_at
        )`,
        updatedAt: now,
      },
    });
}

/**
 * Statement that removes one order's contribution. The counters are clamped at
 * zero; first/last order timestamps are recomputed only when the removed order
 * was the boundary, so repeat calls cannot drift them.
 */
export function buildCustomerStatsReverseStatement(
  db: CommerceDatabase,
  input: { storeId: string; orderId: string }
) {
  const orderCreatedAt = sql`(
    select o.created_at from "order" o
    where o.id = ${input.orderId} and o.store_id = ${input.storeId}
  )`;
  const remainingMin = sql`(
    select min(o.created_at) from "order" o
    where o.store_id = ${input.storeId}
      and o.customer_id = customer_stats.customer_id
      and o.id <> ${input.orderId}
      and o.deleted_at is null
      and o.status not in ${EXCLUDED_ORDER_STATUSES}
  )`;
  const remainingMax = sql`(
    select max(o.created_at) from "order" o
    where o.store_id = ${input.storeId}
      and o.customer_id = customer_stats.customer_id
      and o.id <> ${input.orderId}
      and o.deleted_at is null
      and o.status not in ${EXCLUDED_ORDER_STATUSES}
  )`;

  return db
    .update(customerStats)
    .set({
      ordersCount: sql`max(0, ${customerStats.ordersCount} - 1)`,
      totalSpent: sql`max(
        0,
        ${customerStats.totalSpent} - ${ORDER_CONTRIBUTION_SQL(
          input.storeId,
          input.orderId
        )}
      )`,
      firstOrderAt: sql`case
        when ${customerStats.ordersCount} - 1 <= 0 then null
        when ${customerStats.firstOrderAt} is null then ${remainingMin}
        when ${customerStats.firstOrderAt} >= coalesce(${orderCreatedAt}, ${customerStats.firstOrderAt})
          then ${remainingMin}
        else ${customerStats.firstOrderAt}
      end`,
      lastOrderAt: sql`case
        when ${customerStats.ordersCount} - 1 <= 0 then null
        when ${customerStats.lastOrderAt} is null then ${remainingMax}
        when ${customerStats.lastOrderAt} <= coalesce(${orderCreatedAt}, ${customerStats.lastOrderAt})
          then ${remainingMax}
        else ${customerStats.lastOrderAt}
      end`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(customerStats.storeId, input.storeId),
        sql`${customerStats.customerId} = (
          select o.customer_id from "order" o
          where o.id = ${input.orderId} and o.store_id = ${input.storeId}
        )`,
        ORDER_CUSTOMER_OWNED_BY_ID_SQL(input.storeId, input.orderId)
      )
    );
}

/**
 * Statement that applies an order-edit total delta. The delta only reaches
 * `total_spent` when the order uses the store's default currency; edits that
 * leave the total unchanged do not touch the row.
 */
export function buildCustomerStatsTotalAdjustmentStatement(
  db: CommerceDatabase,
  input: { storeId: string; orderId: string; delta: number }
) {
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
        ORDER_CUSTOMER_OWNED_BY_ID_SQL(input.storeId, input.orderId),
        sql`${input.delta} <> 0`,
        sql`(
          select o.currency_code from "order" o
          where o.id = ${input.orderId} and o.store_id = ${input.storeId}
        ) = ${DEFAULT_CURRENCY_SQL(input.storeId)}`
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

/** Reverses one order's contribution after it is canceled. */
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

/** Applies an order total delta (default currency only). */
export async function adjustCustomerStatsOnEdit(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  delta: number
): Promise<boolean> {
  const result = await buildCustomerStatsTotalAdjustmentStatement(db, {
    storeId,
    orderId,
    delta,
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
      totalSpent: sql<number>`coalesce(sum(${CORRELATED_ORDER_CONTRIBUTION_SQL}), 0)`.as("total_spent"),
      firstOrderAt: sql<Date>`min(${order.createdAt})`.as("first_order_at"),
      lastOrderAt: sql<Date>`max(${order.createdAt})`.as("last_order_at"),
      updatedAt: sql<Date>`${now.getTime()}`.as("updated_at"),
    })
    .from(order)
    .where(
      and(
        eq(order.storeId, storeId),
        isNull(order.deletedAt),
        sql`${order.customerId} is not null`,
        sql`${order.status} not in ${EXCLUDED_ORDER_STATUSES}`,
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
