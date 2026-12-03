import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { store } from "./store";
import type { WebhookPayload } from "../common/data";
import type { Metadata } from "../common/metadata";

/**
 * Audit + transactional outbox. Audit rows intentionally have no FK to
 * `store` so deleting a store cannot erase its history.
 */

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id"),
    actorId: text("actor_id"),
    actorType: text("actor_type"),
    method: text("method").notNull(),
    path: text("path").notNull(),
    resource: text("resource"),
    resourceId: text("resource_id"),
    statusCode: integer("status_code").notNull(),
    requestId: text("request_id"),
    ip: text("ip"),
    userAgent: text("user_agent"),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
  },
  (table) => [
    index("ix_audit_log_store_id").on(table.storeId),
    index("ix_audit_log_created_at").on(table.createdAt),
    index("ix_audit_log_resource").on(table.resource, table.resourceId),
    index("ix_audit_log_store_created").on(
      table.storeId,
      table.createdAt
    ),
  ]
);

export const OUTBOX_STATUSES = ["pending", "processed", "failed"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export const outboxEvent = sqliteTable(
  "outbox_event",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    eventType: text("event_type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    payload: text("payload", { mode: "json" })
      .$type<WebhookPayload>()
      .notNull(),
    status: text("status")
      .$type<OutboxStatus>()
      .default("pending")
      .notNull(),
    attempts: integer("attempts").default(0).notNull(),
    availableAt: integer("available_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    processedAt: integer("processed_at", { mode: "timestamp_ms" }),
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
    index("ix_outbox_event_store_status").on(table.storeId, table.status),
    index("ix_outbox_event_available_at").on(table.availableAt),
    index("ix_outbox_event_store_status_available").on(
      table.storeId,
      table.status,
      table.availableAt
    ),
    // Distinct-store sweep: `status = 'pending' AND available_at <= now`.
    index("ix_outbox_event_status_available_at").on(
      table.status,
      table.availableAt
    ),
    // Per-store drain: `store_id = ? AND status = 'pending'`
    // ordered by `created_at`.
    index("ix_outbox_event_store_status_created_at").on(
      table.storeId,
      table.status,
      table.createdAt
    ),
  ]
);
