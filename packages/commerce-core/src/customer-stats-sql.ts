import { and, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { CommerceDatabase } from "./db";
import { customerStats } from "./schemas/customer-stats";
import { order } from "./schemas/order";

/**
 * Shared SQL for materialized customer stats.
 *
 * Every writer (record, reverse, edit/exchange adjustment, refund/return/
 * claim/exchange hooks and the admin rebuild) reads the same net order
 * contribution so they converge on the store rebuild result. The helper is
 * exported through the `@edgecart/commerce-core/customer-stats-sql` subpath
 * rather than the package root so it does not change the public commerce
 * facade exports.
 */

/** Alias used by every customer-stats order aggregate. */
export const customerStatsOrder = alias(order, "o");

const EXCLUDED_ORDER_STATUSES_SQL = sql`('canceled', 'draft')`;

/** Canonical countable-order predicate for the `o` alias. */
export const COUNTABLE_ORDER_SQL = sql`${customerStatsOrder.deletedAt} is null
  and ${customerStatsOrder.canceledAt} is null
  and ${customerStatsOrder.status} not in ${EXCLUDED_ORDER_STATUSES_SQL}`;

const ORDER_DEFAULT_CURRENCY_SQL = sql`(
  select sc.currency_code
  from store_currency sc
  where sc.store_id = ${customerStatsOrder.storeId} and sc.is_default = 1
  limit 1
)`;

/**
 * Canonical net contribution of one countable order in the store's default
 * currency.
 *
 * The latest order summary total is reduced by:
 * - the order's payment collection `refunded_amount`, which already sums all
 *   succeeded payment refunds on the order (both direct refunds and refunds
 *   linked to a return/claim/exchange via metadata), and
 * - the `manual_refund_amount` of the order's non-canceled returns, claims and
 *   exchanges, which are refunds recorded outside the payment table.
 *
 * Entity `refund_amount` columns are deliberately not subtracted: they equal
 * `manual_refund_amount + linked payment refunds`, so using them alongside
 * `payment_collection.refunded_amount` would double count linked refunds.
 * The result is clamped at zero per order. Non-default-currency orders and
 * mismatched collection currencies contribute zero, matching the existing
 * default-currency spend rule.
 */
export const ORDER_NET_CONTRIBUTION_SQL = sql`case
  when ${customerStatsOrder.currencyCode} = ${ORDER_DEFAULT_CURRENCY_SQL}
    then max(0,
      coalesce((
        select json_extract(os.totals, '$.total')
        from order_summary os
        where os.store_id = ${customerStatsOrder.storeId}
          and os.order_id = ${customerStatsOrder.id}
        order by os.version desc
        limit 1
      ), 0)
      - coalesce((
        select sum(pc.refunded_amount)
        from payment_collection pc
        where pc.store_id = ${customerStatsOrder.storeId}
          and pc.order_id = ${customerStatsOrder.id}
          and pc.currency_code = ${customerStatsOrder.currencyCode}
      ), 0)
      - coalesce((
        select sum(r.manual_refund_amount)
        from order_return r
        where r.store_id = ${customerStatsOrder.storeId}
          and r.order_id = ${customerStatsOrder.id}
          and r.status <> 'canceled'
      ), 0)
      - coalesce((
        select sum(c.manual_refund_amount)
        from order_claim c
        where c.store_id = ${customerStatsOrder.storeId}
          and c.order_id = ${customerStatsOrder.id}
          and c.status <> 'canceled'
      ), 0)
      - coalesce((
        select sum(e.manual_refund_amount)
        from order_exchange e
        where e.store_id = ${customerStatsOrder.storeId}
          and e.order_id = ${customerStatsOrder.id}
          and e.status <> 'canceled'
      ), 0)
    )
  else 0
end`;

/**
 * Correlated aggregate expressions over the customer_stats row being updated.
 * All of them run against the shared countable predicate and net
 * contribution expression.
 */
export function customerStatsOrderAggregatesForCustomerSql(storeId: string): {
  ordersCount: SQL;
  totalSpent: SQL;
  firstOrderAt: SQL;
  lastOrderAt: SQL;
} {
  const countableOrders = sql`from "order" o
    where o.store_id = ${storeId}
      and o.customer_id = customer_stats.customer_id
      and ${COUNTABLE_ORDER_SQL}`;

  return {
    ordersCount: sql`(select count(*) ${countableOrders})`,
    totalSpent: sql`(select coalesce(sum(${ORDER_NET_CONTRIBUTION_SQL}), 0) ${countableOrders})`,
    firstOrderAt: sql`(select min(o.created_at) ${countableOrders})`,
    lastOrderAt: sql`(select max(o.created_at) ${countableOrders})`,
  };
}

/**
 * Recompute one customer's materialized row from all of their countable orders
 * after a change to the target order's money state. Idempotent under repeats
 * and concurrent batches: the statement always writes absolute sums rather
 * than arithmetic deltas. The target-order guard keeps deleted, guest, and
 * cross-store-customer orders a no-op; the optional `fence` keeps order
 * cancellation's finalize fence intact.
 */
export function buildCustomerStatsRecomputeForOrderStatement(
  db: CommerceDatabase,
  input: { storeId: string; orderId: string; fence?: SQL }
) {
  const aggregates = customerStatsOrderAggregatesForCustomerSql(
    input.storeId
  );

  return db
    .update(customerStats)
    .set({
      ...aggregates,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(customerStats.storeId, input.storeId),
        sql`${customerStats.customerId} = (
          select o.customer_id from "order" o
          where o.id = ${input.orderId} and o.store_id = ${input.storeId}
        )`,
        sql`exists (
          select 1
          from "order" o
          join customer c on c.id = o.customer_id and c.store_id = o.store_id
          where o.id = ${input.orderId} and o.store_id = ${input.storeId}
        )`,
        ...(input.fence ? [input.fence] : [])
      )
    );
}
