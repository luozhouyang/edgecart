import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { order, orderLineItem } from "./order";
import { store } from "./store";

/**
 * Order change module (Medusa v2 field semantics).
 *
 * Returns, claims, and exchanges are first recorded as a requested
 * `order_change`. Confirming it bumps `order.version` and writes new
 * `order_item` versions, so historical rows stay untouched.
 */

export const ORDER_CHANGE_TYPES = [
  "edit",
  "return",
  "claim",
  "exchange",
] as const;
export type OrderChangeType = (typeof ORDER_CHANGE_TYPES)[number];

export const ORDER_CHANGE_STATUSES = [
  "requested",
  "confirmed",
  "declined",
  "canceled",
] as const;
export type OrderChangeStatus = (typeof ORDER_CHANGE_STATUSES)[number];

export const RETURN_STATUSES = [
  "requested",
  "partially_received",
  "received",
  "canceled",
] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export const CLAIM_TYPES = ["refund", "replace"] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];

export const EXCHANGE_ITEM_TYPES = ["return", "add"] as const;
export type ExchangeItemType = (typeof EXCHANGE_ITEM_TYPES)[number];

export const orderChange = sqliteTable(
  "order_change",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    type: text("type").$type<OrderChangeType>().notNull(),
    status: text("status")
      .$type<OrderChangeStatus>()
      .default("requested")
      .notNull(),
    version: integer("version").notNull(),
    requestedBy: text("requested_by"),
    requestedAt: integer("requested_at", { mode: "timestamp_ms" }),
    confirmedBy: text("confirmed_by"),
    confirmedAt: integer("confirmed_at", { mode: "timestamp_ms" }),
    declinedBy: text("declined_by"),
    declinedAt: integer("declined_at", { mode: "timestamp_ms" }),
    canceledBy: text("canceled_by"),
    canceledAt: integer("canceled_at", { mode: "timestamp_ms" }),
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
    index("ix_order_change_order_id").on(table.orderId),
    index("ix_order_change_status").on(table.status),
    index("ix_order_change_store_id").on(table.storeId),
  ]
);

export const orderChangeAction = sqliteTable(
  "order_change_action",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderChangeId: text("order_change_id")
      .notNull()
      .references(() => orderChange.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    reference: text("reference"),
    referenceId: text("reference_id"),
    amount: integer("amount"),
    details: text("details", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
  },
  (table) => [
    index("ix_order_change_action_change_id").on(table.orderChangeId),
  ]
);

export const orderReturn = sqliteTable(
  "order_return",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    orderChangeId: text("order_change_id").references(() => orderChange.id, {
      onDelete: "set null",
    }),
    status: text("status")
      .$type<ReturnStatus>()
      .default("requested")
      .notNull(),
    /** Integer minor units. */
    refundAmount: integer("refund_amount").default(0).notNull(),
    /**
     * Refunded outside the payment table (no `payment_id`). Kept separately
     * so payment-webhook recomputes do not overwrite it: the final total is
     * `manual_refund_amount + sum(succeeded payment refunds)`.
     */
    manualRefundAmount: integer("manual_refund_amount").default(0).notNull(),
    receivedAt: integer("received_at", { mode: "timestamp_ms" }),
    refundedAt: integer("refunded_at", { mode: "timestamp_ms" }),
    canceledAt: integer("canceled_at", { mode: "timestamp_ms" }),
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
    index("ix_order_return_order_id").on(table.orderId),
    index("ix_order_return_status").on(table.status),
  ]
);

export const orderReturnItem = sqliteTable(
  "order_return_item",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    returnId: text("return_id")
      .notNull()
      .references(() => orderReturn.id, { onDelete: "cascade" }),
    itemId: text("item_id")
      .notNull()
      .references(() => orderLineItem.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    receivedQuantity: integer("received_quantity").default(0).notNull(),
    damagedQuantity: integer("damaged_quantity").default(0).notNull(),
    reason: text("reason"),
    note: text("note"),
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
    uniqueIndex("uq_order_return_item").on(table.returnId, table.itemId),
    index("ix_order_return_item_return_id").on(table.returnId),
  ]
);

export const orderClaim = sqliteTable(
  "order_claim",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    orderChangeId: text("order_change_id").references(() => orderChange.id, {
      onDelete: "set null",
    }),
    type: text("type").$type<ClaimType>().default("refund").notNull(),
    status: text("status")
      .$type<ReturnStatus>()
      .default("requested")
      .notNull(),
    refundAmount: integer("refund_amount").default(0).notNull(),
    /** See `orderReturn.manualRefundAmount`. */
    manualRefundAmount: integer("manual_refund_amount").default(0).notNull(),
    receivedAt: integer("received_at", { mode: "timestamp_ms" }),
    refundedAt: integer("refunded_at", { mode: "timestamp_ms" }),
    canceledAt: integer("canceled_at", { mode: "timestamp_ms" }),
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
  (table) => [index("ix_order_claim_order_id").on(table.orderId)]
);

export const orderClaimItem = sqliteTable(
  "order_claim_item",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    claimId: text("claim_id")
      .notNull()
      .references(() => orderClaim.id, { onDelete: "cascade" }),
    itemId: text("item_id")
      .notNull()
      .references(() => orderLineItem.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    receivedQuantity: integer("received_quantity").default(0).notNull(),
    damagedQuantity: integer("damaged_quantity").default(0).notNull(),
    reason: text("reason"),
    note: text("note"),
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
    uniqueIndex("uq_order_claim_item").on(table.claimId, table.itemId),
  ]
);

export const orderExchange = sqliteTable(
  "order_exchange",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    orderChangeId: text("order_change_id").references(() => orderChange.id, {
      onDelete: "set null",
    }),
    status: text("status")
      .$type<ReturnStatus>()
      .default("requested")
      .notNull(),
    refundAmount: integer("refund_amount").default(0).notNull(),
    /** See `orderReturn.manualRefundAmount`. */
    manualRefundAmount: integer("manual_refund_amount").default(0).notNull(),
    receivedAt: integer("received_at", { mode: "timestamp_ms" }),
    refundedAt: integer("refunded_at", { mode: "timestamp_ms" }),
    canceledAt: integer("canceled_at", { mode: "timestamp_ms" }),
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
  (table) => [index("ix_order_exchange_order_id").on(table.orderId)]
);

export const orderExchangeItem = sqliteTable(
  "order_exchange_item",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    exchangeId: text("exchange_id")
      .notNull()
      .references(() => orderExchange.id, { onDelete: "cascade" }),
    type: text("type").$type<ExchangeItemType>().notNull(),
    /** Set for `return` items, and for `add` items after confirmation. */
    itemId: text("item_id").references(() => orderLineItem.id, {
      onDelete: "set null",
    }),
    /** Set for `add` items before confirmation. */
    variantId: text("variant_id"),
    quantity: integer("quantity").notNull(),
    receivedQuantity: integer("received_quantity").default(0).notNull(),
    damagedQuantity: integer("damaged_quantity").default(0).notNull(),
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
    index("ix_order_exchange_item_exchange_id").on(table.exchangeId),
  ]
);
