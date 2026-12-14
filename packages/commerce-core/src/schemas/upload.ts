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
 * One R2 object uploaded through the admin upload endpoint.
 *
 * Rows are written after the R2 put succeeds so the cleanup sweep knows which
 * objects exist. Deleting is a soft delete: the metadata row is kept (and
 * marked with `deleted_at`) after the R2 object is removed so the storage
 * admin page can show history.
 */
export const uploadObject = sqliteTable(
  "upload_object",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    r2Key: text("r2_key").notNull(),
    contentType: text("content_type").notNull(),
    /** Public serving path; stored so cleanup can join on product_image.url. */
    url: text("url").notNull().default(""),
    size: integer("size").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_upload_object_key").on(table.storeId, table.r2Key),
    index("ix_upload_object_created").on(table.storeId, table.createdAt),
    index("ix_upload_object_deleted").on(table.storeId, table.deletedAt),
  ]
);

export type UploadObjectRow = typeof uploadObject.$inferSelect;
export type NewUploadObjectRow = typeof uploadObject.$inferInsert;
