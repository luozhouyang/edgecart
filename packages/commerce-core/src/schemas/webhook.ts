import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { WebhookDeliveryStatus, WebhookPayload, Metadata } from "@edgecart/contract";
import { store } from "./store";

export const WEBHOOK_DELIVERY_STATUSES = [
  "pending",
  "delivered",
  "failed",
] as const satisfies readonly WebhookDeliveryStatus[];

type AssertNever<T extends never> = T;
type _WebhookDeliveryStatusesCovered = AssertNever<
  Exclude<WebhookDeliveryStatus, (typeof WEBHOOK_DELIVERY_STATUSES)[number]>
>;

export const webhookEndpoint = sqliteTable(
  "webhook_endpoint",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    /**
     * HMAC signing secret. It must remain readable to sign outgoing requests;
     * API reads only expose a redacted form.
     */
    secret: text("secret").notNull(),
    description: text("description"),
    /** Exact event types, or `["*"]` for every event. */
    events: text("events", { mode: "json" })
      .$type<string[]>()
      .notNull(),
    active: integer("active", { mode: "boolean" })
      .default(true)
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
    uniqueIndex("uq_webhook_endpoint_store_url").on(
      table.storeId,
      table.url
    ),
    index("ix_webhook_endpoint_store_active").on(
      table.storeId,
      table.active
    ),
  ]
);

export const webhookDelivery = sqliteTable(
  "webhook_delivery",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    endpointId: text("endpoint_id")
      .notNull()
      .references(() => webhookEndpoint.id, { onDelete: "cascade" }),
    /** Outbox event id; unique per endpoint for idempotent fan-out. */
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    /** Serialized outbox event, retained after outbox retention purges. */
    event: text("event", { mode: "json" })
      .$type<WebhookPayload>()
      .notNull(),
    status: text("status")
      .$type<WebhookDeliveryStatus>()
      .default("pending")
      .notNull(),
    attempts: integer("attempts").default(0).notNull(),
    nextAttemptAt: integer("next_attempt_at", {
      mode: "timestamp_ms",
    })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    lastAttemptAt: integer("last_attempt_at", { mode: "timestamp_ms" }),
    responseStatus: integer("response_status"),
    error: text("error"),
    deliveredAt: integer("delivered_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_webhook_delivery_endpoint_event").on(
      table.endpointId,
      table.eventId
    ),
    index("ix_webhook_delivery_status_next").on(
      table.status,
      table.nextAttemptAt
    ),
    index("ix_webhook_delivery_store_status_created").on(
      table.storeId,
      table.status,
      table.createdAt
    ),
    index("ix_webhook_delivery_endpoint_status").on(
      table.endpointId,
      table.status
    ),
  ]
);
