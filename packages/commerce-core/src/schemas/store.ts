import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { StoreStatus, Metadata } from "@edgecart/contract";
import { currency } from "./currency";

export const STORE_STATUSES = [
  "active",
  "inactive",
  "suspended",
] as const satisfies readonly StoreStatus[];

type AssertNever<T extends never> = T;
type _StoreStatusesCovered = AssertNever<
  Exclude<StoreStatus, (typeof STORE_STATUSES)[number]>
>;

export const store = sqliteTable(
  "store",
  {
    id: text("id").primaryKey().notNull(),
    name: text("name").notNull(),
    handle: text("handle").notNull(),
    domain: text("domain"),
    description: text("description"),
    logoUrl: text("logo_url"),
    status: text("status").$type<StoreStatus>().default("active").notNull(),
    timezone: text("timezone").default("UTC").notNull(),
    defaultRegionId: text("default_region_id"),
    defaultSalesChannelId: text("default_sales_channel_id"),
    defaultLocationId: text("default_location_id"),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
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
    uniqueIndex("uq_store_handle")
      .on(table.handle)
      .where(sql`deleted_at is null`),
    uniqueIndex("uq_store_domain")
      .on(table.domain)
      .where(sql`deleted_at is null and domain is not null`),
    index("ix_store_deleted_at").on(table.deletedAt),
  ]
);

export const storeCurrency = sqliteTable(
  "store_currency",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    currencyCode: text("currency_code")
      .notNull()
      .references(() => currency.code),
    isDefault: integer("is_default", { mode: "boolean" })
      .default(false)
      .notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_store_currency").on(table.storeId, table.currencyCode),
    uniqueIndex("uq_store_default_currency")
      .on(table.storeId)
      .where(sql`is_default = 1`),
    index("ix_store_currency_store_id").on(table.storeId),
  ]
);

export const storeLocale = sqliteTable(
  "store_locale",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    localeCode: text("locale_code").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_store_locale").on(table.storeId, table.localeCode),
    index("ix_store_locale_store_id").on(table.storeId),
  ]
);
