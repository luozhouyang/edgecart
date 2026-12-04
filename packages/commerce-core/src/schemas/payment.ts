import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { PaymentCollectionStatus, PaymentSessionStatus, RefundStatus, ProviderData, WebhookPayload, Metadata } from "@edgecart/contract";
import { cart } from "./cart";
import { currency } from "./currency";
import { order } from "./order";
import { store } from "./store";


export const PAYMENT_COLLECTION_STATUSES = [
  "not_paid",
  "awaiting",
  "authorized",
  "partially_authorized",
  "canceled",
  "failed",
  "partially_captured",
  "completed",
] as const satisfies readonly PaymentCollectionStatus[];

export const PAYMENT_SESSION_STATUSES = [
  "pending",
  "requires_more",
  "authorized",
  "error",
  "canceled",
  "pending_authorization",
] as const satisfies readonly PaymentSessionStatus[];

export const REFUND_STATUSES = [
  "pending",
  "succeeded",
  "failed",
  "canceled",
] as const satisfies readonly RefundStatus[];

type AssertNever<T extends never> = T;
type _PaymentCollectionStatusesCovered = AssertNever<
  Exclude<PaymentCollectionStatus, (typeof PAYMENT_COLLECTION_STATUSES)[number]>
>;
type _PaymentSessionStatusesCovered = AssertNever<
  Exclude<PaymentSessionStatus, (typeof PAYMENT_SESSION_STATUSES)[number]>
>;
type _RefundStatusesCovered = AssertNever<
  Exclude<RefundStatus, (typeof REFUND_STATUSES)[number]>
>;

export const paymentCollection = sqliteTable(
  "payment_collection",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    cartId: text("cart_id").references(() => cart.id, {
      onDelete: "set null",
    }),
    orderId: text("order_id").references(() => order.id, {
      onDelete: "set null",
    }),
    currencyCode: text("currency_code")
      .notNull()
      .references(() => currency.code),
    /** Integer minor units. */
    amount: integer("amount").notNull(),
    authorizedAmount: integer("authorized_amount").default(0).notNull(),
    capturedAmount: integer("captured_amount").default(0).notNull(),
    refundedAmount: integer("refunded_amount").default(0).notNull(),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    status: text("status")
      .$type<PaymentCollectionStatus>()
      .default("not_paid")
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
  },
  (table) => [
    uniqueIndex("uq_payment_collection_store_cart")
      .on(table.storeId, table.cartId)
      .where(sql`cart_id is not null`),
    uniqueIndex("uq_payment_collection_store_order")
      .on(table.storeId, table.orderId)
      .where(sql`order_id is not null`),
    index("ix_payment_collection_store_id").on(table.storeId),
    index("ix_payment_collection_status").on(table.status),
  ]
);

export const paymentSession = sqliteTable(
  "payment_session",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    paymentCollectionId: text("payment_collection_id")
      .notNull()
      .references(() => paymentCollection.id, { onDelete: "cascade" }),
    currencyCode: text("currency_code")
      .notNull()
      .references(() => currency.code),
    amount: integer("amount").notNull(),
    providerId: text("provider_id").notNull(),
    data: text("data", { mode: "json" }).$type<ProviderData>(),
    context: text("context", { mode: "json" }).$type<
      Metadata
    >(),
    status: text("status")
      .$type<PaymentSessionStatus>()
      .default("pending")
      .notNull(),
    authorizedAt: integer("authorized_at", { mode: "timestamp_ms" }),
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
    index("ix_payment_session_collection_id").on(table.paymentCollectionId),
    index("ix_payment_session_status").on(table.status),
    // One active session per provider and collection: concurrent creates
    // cannot mint two full-amount intents for the same checkout.
    uniqueIndex("uq_payment_session_active")
      .on(table.paymentCollectionId, table.providerId)
      .where(
        sql`status in ('pending', 'requires_more', 'pending_authorization')`
      ),
  ]
);

export const payment = sqliteTable(
  "payment",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    paymentCollectionId: text("payment_collection_id")
      .notNull()
      .references(() => paymentCollection.id, { onDelete: "cascade" }),
    paymentSessionId: text("payment_session_id").references(
      () => paymentSession.id,
      { onDelete: "set null" }
    ),
    amount: integer("amount").notNull(),
    currencyCode: text("currency_code")
      .notNull()
      .references(() => currency.code),
    providerId: text("provider_id").notNull(),
    data: text("data", { mode: "json" }).$type<ProviderData>(),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    capturedAt: integer("captured_at", { mode: "timestamp_ms" }),
    canceledAt: integer("canceled_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_payment_session_id").on(table.paymentSessionId),
    index("ix_payment_collection_id").on(table.paymentCollectionId),
  ]
);

export const capture = sqliteTable(
  "capture",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    paymentId: text("payment_id")
      .notNull()
      .references(() => payment.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    reference: text("reference"),
    /**
     * Optional caller-supplied key for provider captures. Retries with the
     * same key replay the existing capture instead of capturing twice.
     */
    idempotencyKey: text("idempotency_key"),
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
    index("ix_capture_payment_id").on(table.paymentId),
    uniqueIndex("uq_capture_payment_idempotency")
      .on(table.paymentId, table.idempotencyKey)
      .where(sql`idempotency_key is not null`),
    // Provider references are stable across API and webhook paths.
    uniqueIndex("uq_capture_payment_reference")
      .on(table.paymentId, table.reference)
      .where(sql`reference is not null`),
  ]
);

export const refund = sqliteTable(
  "refund",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    paymentId: text("payment_id")
      .notNull()
      .references(() => payment.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    reference: text("reference"),
    /**
     * Caller-supplied key that makes the refund idempotent at the payment
     * provider (Medusa v2.22 semantics). Replays never move funds twice.
     */
    idempotencyKey: text("idempotency_key"),
    /**
     * Provider refund state. Only `succeeded` rows move the collection
     * counters and order-change bookkeeping; a later failed/canceled event
     * reverses them without deleting the audit row.
     */
    status: text("status")
      .$type<RefundStatus>()
      .default("succeeded")
      .notNull(),
    error: text("error"),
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
    index("ix_refund_payment_id").on(table.paymentId),
    index("ix_refund_status").on(table.status),
    uniqueIndex("uq_refund_payment_idempotency")
      .on(table.paymentId, table.idempotencyKey)
      .where(sql`idempotency_key is not null`),
    uniqueIndex("uq_refund_payment_reference")
      .on(table.paymentId, table.reference)
      .where(sql`reference is not null`),
  ]
);

export const paymentWebhookEvent = sqliteTable(
  "payment_webhook_event",
  {
    id: text("id").primaryKey().notNull(),
    providerId: text("provider_id").notNull(),
    eventId: text("event_id").notNull(),
    type: text("type"),
    payload: text("payload", { mode: "json" }).$type<WebhookPayload>(),
    processedAt: integer("processed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_payment_webhook_event_provider_event").on(
      table.providerId,
      table.eventId
    ),
  ]
);
