import { sql } from "drizzle-orm";
import {
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { customer } from "./customer";
import { store } from "./store";

/**
 * Materialized per-customer order aggregates used by customer segments and
 * promotion rules. `total_spent` only counts orders in the store's default
 * currency.
 */
export const customerStats = sqliteTable(
  "customer_stats",
  {
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    customerId: text("customer_id")
      .notNull()
      .references(() => customer.id, { onDelete: "cascade" }),
    ordersCount: integer("orders_count").default(0).notNull(),
    totalSpent: integer("total_spent").default(0).notNull(),
    firstOrderAt: integer("first_order_at", { mode: "timestamp_ms" }),
    lastOrderAt: integer("last_order_at", { mode: "timestamp_ms" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.storeId, table.customerId] })]
);
