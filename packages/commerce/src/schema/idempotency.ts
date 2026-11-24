import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { store } from "./store";

/**
 * Minimal Idempotency-Key store for checkout. Rows are scoped by
 * (store, key, path); the response body is replayed verbatim.
 */
export const idempotencyKey = sqliteTable(
  "idempotency_key",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    requestPath: text("request_path").notNull(),
    requestMethod: text("request_method").notNull(),
    requestHash: text("request_hash"),
    responseCode: integer("response_code"),
    responseBody: text("response_body"),
    recoveryPoint: text("recovery_point"),
    lockedAt: integer("locked_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_idempotency_store_key_path").on(
      table.storeId,
      table.key,
      table.requestPath
    ),
    index("ix_idempotency_store_id").on(table.storeId),
  ]
);
