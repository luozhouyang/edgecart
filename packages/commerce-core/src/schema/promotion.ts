import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { cart } from "./cart";
import { currency } from "./currency";
import { store } from "./store";

/**
 * Promotion module (Medusa v2 field semantics).
 *
 * Cart discounts are computed on read as adjustments. `used` and campaign
 * budget counters are incremented atomically during checkout.
 */

export const PROMOTION_TYPES = ["standard", "buyget"] as const;
export type PromotionType = (typeof PROMOTION_TYPES)[number];

export const PROMOTION_STATUSES = ["draft", "active", "inactive"] as const;
export type PromotionStatus = (typeof PROMOTION_STATUSES)[number];

export const APPLICATION_METHOD_TYPES = ["fixed", "percentage"] as const;
export type ApplicationMethodType =
  (typeof APPLICATION_METHOD_TYPES)[number];

export const APPLICATION_TARGET_TYPES = [
  "order",
  "items",
  "shipping_methods",
] as const;
export type ApplicationTargetType =
  (typeof APPLICATION_TARGET_TYPES)[number];

export const APPLICATION_ALLOCATIONS = ["each", "across", "once"] as const;
export type ApplicationAllocation =
  (typeof APPLICATION_ALLOCATIONS)[number];

export const PROMOTION_RULE_OPERATORS = [
  "eq",
  "ne",
  "in",
  "nin",
  "gt",
  "gte",
  "lt",
  "lte",
] as const;
export type PromotionRuleOperator =
  (typeof PROMOTION_RULE_OPERATORS)[number];

export const campaign = sqliteTable(
  "campaign",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    campaignIdentifier: text("campaign_identifier"),
    startsAt: integer("starts_at", { mode: "timestamp_ms" }),
    endsAt: integer("ends_at", { mode: "timestamp_ms" }),
    budgetType: text("budget_type").$type<"spend" | "usage">(),
    /** Integer minor units for `spend`, count for `usage`. */
    budgetLimit: integer("budget_limit"),
    budgetUsed: integer("budget_used").default(0).notNull(),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    uniqueIndex("uq_campaign_store_identifier")
      .on(table.storeId, table.campaignIdentifier)
      .where(sql`deleted_at is null and campaign_identifier is not null`),
    index("ix_campaign_store_id").on(table.storeId),
  ]
);

export const promotion = sqliteTable(
  "promotion",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    code: text("code"),
    isAutomatic: integer("is_automatic", { mode: "boolean" })
      .default(false)
      .notNull(),
    isTaxInclusive: integer("is_tax_inclusive", { mode: "boolean" })
      .default(false)
      .notNull(),
    limit: integer("limit"),
    used: integer("used").default(0).notNull(),
    type: text("type").$type<PromotionType>().default("standard").notNull(),
    status: text("status")
      .$type<PromotionStatus>()
      .default("draft")
      .notNull(),
    campaignId: text("campaign_id").references(() => campaign.id, {
      onDelete: "set null",
    }),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    uniqueIndex("uq_promotion_store_code")
      .on(table.storeId, table.code)
      .where(sql`deleted_at is null and code is not null`),
    index("ix_promotion_store_id").on(table.storeId),
    index("ix_promotion_status").on(table.status),
  ]
);

export const applicationMethod = sqliteTable(
  "application_method",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    promotionId: text("promotion_id")
      .notNull()
      .references(() => promotion.id, { onDelete: "cascade" }),
    type: text("type").$type<ApplicationMethodType>().notNull(),
    targetType: text("target_type")
      .$type<ApplicationTargetType>()
      .notNull(),
    /** Percentage 0-100, or fixed amount in minor units. */
    value: integer("value").notNull(),
    currencyCode: text("currency_code").references(() => currency.code, {
      onDelete: "set null",
    }),
    maxQuantity: integer("max_quantity"),
    buyRulesMinQuantity: integer("buy_rules_min_quantity"),
    applyToQuantity: integer("apply_to_quantity"),
    allocation: text("allocation")
      .$type<ApplicationAllocation>()
      .default("each")
      .notNull(),
    targetSelectionStrategy: text("target_selection_strategy"),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    uniqueIndex("uq_application_method_promotion").on(table.promotionId),
    index("ix_application_method_store_id").on(table.storeId),
  ]
);

export const promotionRule = sqliteTable(
  "promotion_rule",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    promotionId: text("promotion_id")
      .notNull()
      .references(() => promotion.id, { onDelete: "cascade" }),
    attribute: text("attribute").notNull(),
    operator: text("operator").$type<PromotionRuleOperator>().notNull(),
    values: text("values", { mode: "json" })
      .$type<(string | number)[]>()
      .notNull(),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    index("ix_promotion_rule_promotion_id").on(table.promotionId),
  ]
);

export const cartPromotion = sqliteTable(
  "cart_promotion",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    cartId: text("cart_id")
      .notNull()
      .references(() => cart.id, { onDelete: "cascade" }),
    promotionId: text("promotion_id")
      .notNull()
      .references(() => promotion.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_cart_promotion").on(table.cartId, table.promotionId),
    index("ix_cart_promotion_cart_id").on(table.cartId),
  ]
);
