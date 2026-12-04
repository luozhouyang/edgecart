import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { PriceListStatus, PriceListType, PriceRuleOperator, Metadata } from "@edgecart/contract";
import { currency } from "./currency";
import { productVariant } from "./catalog";
import { store } from "./store";

/**
 * Pricing module (Medusa v2 field semantics).
 *
 * Amounts are integer minor units (USD 20.50 -> 2050), unlike Medusa v2's
 * decimal major units. This is an intentional, documented deviation.
 */

export const PRICE_LIST_STATUSES = [
  "active",
  "draft",
] as const satisfies readonly PriceListStatus[];

export const PRICE_LIST_TYPES = [
  "sale",
  "override",
] as const satisfies readonly PriceListType[];

type AssertNever<T extends never> = T;
type _PriceListStatusesCovered = AssertNever<
  Exclude<PriceListStatus, (typeof PRICE_LIST_STATUSES)[number]>
>;
type _PriceListTypesCovered = AssertNever<
  Exclude<PriceListType, (typeof PRICE_LIST_TYPES)[number]>
>;

export const PRICE_RULE_OPERATORS = [
  "gte",
  "lte",
  "gt",
  "lt",
  "eq",
] as const satisfies readonly PriceRuleOperator[];

type _PriceRuleOperatorsCovered = AssertNever<
  Exclude<PriceRuleOperator, (typeof PRICE_RULE_OPERATORS)[number]>
>;

export const priceSet = sqliteTable(
  "price_set",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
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
    index("ix_price_set_store_id").on(table.storeId),
    index("ix_price_set_deleted_at").on(table.deletedAt),
  ]
);

export const priceList = sqliteTable(
  "price_list",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status")
      .$type<PriceListStatus>()
      .default("draft")
      .notNull(),
    type: text("type").$type<PriceListType>().default("sale").notNull(),
    startsAt: integer("starts_at", { mode: "timestamp_ms" }),
    endsAt: integer("ends_at", { mode: "timestamp_ms" }),
    rulesCount: integer("rules_count").default(0).notNull(),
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
    uniqueIndex("uq_price_list_store_title")
      .on(table.storeId, table.title)
      .where(sql`deleted_at is null`),
    index("ix_price_list_store_id").on(table.storeId),
    index("ix_price_list_status").on(table.status),
  ]
);

export const priceListRule = sqliteTable(
  "price_list_rule",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    priceListId: text("price_list_id")
      .notNull()
      .references(() => priceList.id, { onDelete: "cascade" }),
    attribute: text("attribute").notNull(),
    /** JSON string; exposed as string[] in the DTO. */
    value: text("value").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("ix_price_list_rule_price_list_id").on(table.priceListId),
    index("ix_price_list_rule_store_id").on(table.storeId),
  ]
);

export const price = sqliteTable(
  "price",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    priceSetId: text("price_set_id")
      .notNull()
      .references(() => priceSet.id, { onDelete: "cascade" }),
    priceListId: text("price_list_id").references(() => priceList.id, {
      onDelete: "set null",
    }),
    title: text("title"),
    currencyCode: text("currency_code")
      .notNull()
      .references(() => currency.code),
    /** Integer minor units. */
    amount: integer("amount").notNull(),
    minQuantity: integer("min_quantity"),
    maxQuantity: integer("max_quantity"),
    rulesCount: integer("rules_count").default(0).notNull(),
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
    index("ix_price_price_set_id").on(table.priceSetId),
    index("ix_price_store_currency").on(table.storeId, table.currencyCode),
    index("ix_price_price_list_id").on(table.priceListId),
    index("ix_price_deleted_at").on(table.deletedAt),
  ]
);

export const priceRule = sqliteTable(
  "price_rule",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    priceId: text("price_id")
      .notNull()
      .references(() => price.id, { onDelete: "cascade" }),
    attribute: text("attribute").notNull(),
    value: text("value").notNull(),
    operator: text("operator")
      .$type<PriceRuleOperator>()
      .default("eq")
      .notNull(),
    priority: integer("priority").default(0).notNull(),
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
    index("ix_price_rule_price_id").on(table.priceId),
    index("ix_price_rule_store_id").on(table.storeId),
  ]
);

/**
 * Variant -> price set link. One variant owns exactly one price set.
 */
export const productVariantPriceSet = sqliteTable(
  "product_variant_price_set",
  {
    variantId: text("variant_id")
      .primaryKey()
      .notNull()
      .references(() => productVariant.id, { onDelete: "cascade" }),
    priceSetId: text("price_set_id")
      .notNull()
      .references(() => priceSet.id, { onDelete: "cascade" }),
  },
  (table) => [
    uniqueIndex("uq_product_variant_price_set").on(table.priceSetId),
    index("ix_product_variant_price_set_price_set_id").on(table.priceSetId),
  ]
);
