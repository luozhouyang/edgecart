import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type {
  EmailDeliveryStatus,
  EmailTemplate,
} from "@edgecart/contract";
import { order } from "./order";
import { store } from "./store";

export const EMAIL_TEMPLATES = [
  "order_confirmation",
] as const satisfies readonly EmailTemplate[];

export const EMAIL_DELIVERY_STATUSES = [
  "pending",
  "sent",
  "failed",
  "skipped",
] as const satisfies readonly EmailDeliveryStatus[];

type AssertNever<T extends never> = T;
type _EmailTemplatesCovered = AssertNever<
  Exclude<EmailTemplate, (typeof EMAIL_TEMPLATES)[number]>
>;
type _EmailDeliveryStatusesCovered = AssertNever<
  Exclude<EmailDeliveryStatus, (typeof EMAIL_DELIVERY_STATUSES)[number]>
>;

/**
 * Durable transactional-email queue.
 *
 * Rows are fanned out from outbox events (`order.created`) and delivered by
 * the outbox worker with a per-row lease and exponential backoff, mirroring
 * `webhook_delivery`. The unique `(store_id, order_id, template)` index makes
 * fan-out idempotent: a redelivered queue message or a second sweep can never
 * queue the same confirmation twice.
 *
 * `skipped` is terminal and records a deliberate no-send (order opted out of
 * notifications, store missing, or the transport is not configured); `failed`
 * is terminal after the retry budget is exhausted. Both are retained for
 * operator inspection and purged by the same retention sweep as webhooks.
 */
export const emailDelivery = sqliteTable(
  "email_delivery",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    template: text("template").$type<EmailTemplate>().notNull(),
    recipient: text("recipient").notNull(),
    status: text("status")
      .$type<EmailDeliveryStatus>()
      .default("pending")
      .notNull(),
    attempts: integer("attempts").default(0).notNull(),
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    lastAttemptAt: integer("last_attempt_at", {
      mode: "timestamp_ms",
    }),
    sentAt: integer("sent_at", { mode: "timestamp_ms" }),
    /** Transport that accepted the message (`cloudflare_email`/`smtp`). */
    provider: text("provider"),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_email_delivery_store_order_template").on(
      table.storeId,
      table.orderId,
      table.template
    ),
    index("ix_email_delivery_status_next").on(
      table.status,
      table.nextAttemptAt
    ),
    index("ix_email_delivery_store_status_created").on(
      table.storeId,
      table.status,
      table.createdAt
    ),
  ]
);
