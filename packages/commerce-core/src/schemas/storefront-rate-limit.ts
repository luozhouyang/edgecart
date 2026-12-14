import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { store } from "./store";

/**
 * Fixed-window counters for storefront abuse controls. Every row is
 * store-scoped: the bucket key is opaque (cart id or hashed IP), while
 * `store_id` is part of the primary key so the same bucket cannot be shared
 * across stores. Expired windows are purged opportunistically when a claim is
 * made and can also be removed by maintenance.
 */
export const storefrontRateLimit = sqliteTable(
  "storefront_rate_limit",
  {
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    bucket: text("bucket").notNull(),
    windowStart: integer("window_start").notNull(),
    count: integer("count").default(0).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.storeId, table.bucket] }),
    index("ix_storefront_rate_limit_window").on(
      table.storeId,
      table.windowStart
    ),
  ]
);
