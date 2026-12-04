import { sql } from "drizzle-orm";
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { store } from "./store";
import type { Metadata, TaxRateRuleReference } from "@edgecart/contract";

/**
 * Tax module (Medusa v2 field semantics).
 *
 * A tax region is resolved from the cart shipping address: an exact
 * country+province match wins over the country-level region. Rates without
 * rules (or flagged `is_default`) apply to everything; rule-bearing rates only
 * apply to matching products/variants/shipping options.
 */

export const TAX_RATE_RULE_REFERENCES = [
  "product",
  "product_type",
  "variant",
  "shipping_option",
] as const satisfies readonly TaxRateRuleReference[];

type AssertNever<T extends never> = T;
type _TaxRateRuleReferencesCovered = AssertNever<
  Exclude<TaxRateRuleReference, (typeof TAX_RATE_RULE_REFERENCES)[number]>
>;

export const taxRegion = sqliteTable(
  "tax_region",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    countryCode: text("country_code").notNull(),
    provinceCode: text("province_code"),
    providerId: text("provider_id").default("system").notNull(),
    createdBy: text("created_by"),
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
    uniqueIndex("uq_tax_region_store_country")
      .on(table.storeId, table.countryCode)
      .where(sql`deleted_at is null and province_code is null`),
    uniqueIndex("uq_tax_region_store_country_province")
      .on(table.storeId, table.countryCode, table.provinceCode)
      .where(sql`deleted_at is null and province_code is not null`),
    index("ix_tax_region_store_id").on(table.storeId),
  ]
);

export const taxRate = sqliteTable(
  "tax_rate",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    taxRegionId: text("tax_region_id")
      .notNull()
      .references(() => taxRegion.id, { onDelete: "cascade" }),
    /** Percentage, e.g. 8.25 means 8.25%. */
    rate: real("rate").notNull(),
    code: text("code"),
    name: text("name").notNull(),
    isDefault: integer("is_default", { mode: "boolean" })
      .default(false)
      .notNull(),
    isCombinable: integer("is_combinable", { mode: "boolean" })
      .default(false)
      .notNull(),
    createdBy: text("created_by"),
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
    uniqueIndex("uq_tax_rate_region_code")
      .on(table.taxRegionId, table.code)
      .where(sql`deleted_at is null and code is not null`),
    index("ix_tax_rate_store_id").on(table.storeId),
    index("ix_tax_rate_region_id").on(table.taxRegionId),
  ]
);

export const taxRateRule = sqliteTable(
  "tax_rate_rule",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    taxRateId: text("tax_rate_id")
      .notNull()
      .references(() => taxRate.id, { onDelete: "cascade" }),
    reference: text("reference").$type<TaxRateRuleReference>().notNull(),
    referenceId: text("reference_id").notNull(),
    createdBy: text("created_by"),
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
  },
  (table) => [
    uniqueIndex("uq_tax_rate_rule_reference").on(
      table.taxRateId,
      table.reference,
      table.referenceId
    ),
    index("ix_tax_rate_rule_tax_rate_id").on(table.taxRateId),
  ]
);
