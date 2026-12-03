import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { currency } from "./currency";
import { store } from "./store";
import type { Metadata } from "../common/metadata";

export const region = sqliteTable(
  "region",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    currencyCode: text("currency_code")
      .notNull()
      .references(() => currency.code),
    automaticTaxes: integer("automatic_taxes", { mode: "boolean" })
      .default(true)
      .notNull(),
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
    index("ix_region_store_id").on(table.storeId),
    index("ix_region_deleted_at").on(table.deletedAt),
  ]
);

export const regionCountry = sqliteTable(
  "region_country",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    regionId: text("region_id")
      .notNull()
      .references(() => region.id, { onDelete: "cascade" }),
    iso2: text("iso_2").notNull(),
    iso3: text("iso_3").notNull(),
    numCode: text("num_code").notNull(),
    name: text("name").notNull(),
    displayName: text("display_name").notNull(),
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
    uniqueIndex("uq_region_country_store_iso2")
      .on(table.storeId, table.iso2)
      .where(sql`deleted_at is null`),
    index("ix_region_country_region_id").on(table.regionId),
    index("ix_region_country_store_id").on(table.storeId),
  ]
);
