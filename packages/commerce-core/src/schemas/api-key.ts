import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import type { ApiKeyType } from "@edgecart/contract";
import { store } from "./store";
import { salesChannel } from "./sales-channel";

export const API_KEY_TYPES = [
  "publishable",
  "secret",
] as const satisfies readonly ApiKeyType[];

type AssertNever<T extends never> = T;
type _ApiKeyTypesCovered = AssertNever<
  Exclude<ApiKeyType, (typeof API_KEY_TYPES)[number]>
>;

export const apiKey = sqliteTable(
  "api_key",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    salt: text("salt").notNull(),
    redacted: text("redacted").notNull(),
    /**
     * Raw token for *publishable* keys only. Publishable keys are public by
     * design (they ship in the storefront bundle), so the raw value is kept
     * here to let the storefront bootstrap endpoint hand it to the browser.
     * Secret keys never populate this column.
     */
    publicToken: text("public_token"),
    title: text("title").notNull(),
    type: text("type").$type<ApiKeyType>().notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    createdBy: text("created_by").notNull(),
    revokedBy: text("revoked_by"),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_api_key_token").on(table.token),
    uniqueIndex("uq_api_key_public_token")
      .on(table.publicToken)
      .where(sql`public_token is not null`),
    index("ix_api_key_store_id").on(table.storeId),
    index("ix_api_key_type").on(table.type),
    index("ix_api_key_redacted").on(table.redacted),
  ]
);

export const publishableApiKeySalesChannel = sqliteTable(
  "publishable_api_key_sales_channel",
  {
    apiKeyId: text("api_key_id")
      .notNull()
      .references(() => apiKey.id, { onDelete: "cascade" }),
    salesChannelId: text("sales_channel_id")
      .notNull()
      .references(() => salesChannel.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.apiKeyId, table.salesChannelId] }),
    index("ix_paksc_sales_channel_id").on(table.salesChannelId),
  ]
);
