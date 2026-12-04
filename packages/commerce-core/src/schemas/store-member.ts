import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import type { StoreRole } from "@edgecart/contract";
import { store } from "./store";

export const STORE_ROLES = [
  "owner",
  "admin",
  "member",
  "viewer",
] as const satisfies readonly StoreRole[];

type AssertNever<T extends never> = T;
type _StoreRolesCovered = AssertNever<
  Exclude<StoreRole, (typeof STORE_ROLES)[number]>
>;

export const storeMember = sqliteTable(
  "store_member",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    // Better Auth user id. Existing auth IDs are intentionally not migrated,
    // so this is a plain text reference rather than a cross-schema FK.
    userId: text("user_id").notNull(),
    role: text("role").$type<StoreRole>().default("member").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_store_member").on(table.storeId, table.userId),
    index("ix_store_member_user_id").on(table.userId),
    index("ix_store_member_store_id").on(table.storeId),
  ]
);
