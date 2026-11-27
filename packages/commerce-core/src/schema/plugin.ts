import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { store } from "./store";

/**
 * Plugin control plane.
 *
 * Releases are immutable: a given (plugin_id, version) row is never rewritten.
 * Installations are per store and point at one release; capabilities are
 * granted explicitly and recorded as a consent row.
 */

export const PLUGIN_INSTALLATION_STATUSES = [
  "pending_consent",
  "installing",
  "active",
  "disabled",
  "upgrading",
  "uninstalling",
  "failed",
  "removed",
] as const;
export type PluginInstallationStatus =
  (typeof PLUGIN_INSTALLATION_STATUSES)[number];

export const PLUGIN_DELIVERY_STATUSES = [
  "pending",
  "delivered",
  "failed",
  "skipped",
] as const;
export type PluginDeliveryStatus =
  (typeof PLUGIN_DELIVERY_STATUSES)[number];

export const PLUGIN_INVOCATION_STATUSES = [
  "ok",
  "error",
  "timeout",
  "rejected",
] as const;
export type PluginInvocationStatus =
  (typeof PLUGIN_INVOCATION_STATUSES)[number];

export const pluginRelease = sqliteTable(
  "plugin_release",
  {
    id: text("id").primaryKey().notNull(),
    pluginId: text("plugin_id").notNull(),
    version: text("version").notNull(),
    manifest: text("manifest", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    trustHash: text("trust_hash").notNull(),
    bundleKey: text("bundle_key").notNull(),
    bundleHash: text("bundle_hash").notNull(),
    signature: text("signature"),
    publishedAt: integer("published_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    yankedAt: integer("yanked_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_plugin_release_plugin_version").on(
      table.pluginId,
      table.version
    ),
    index("ix_plugin_release_plugin").on(table.pluginId),
    index("ix_plugin_release_trust").on(table.trustHash),
  ]
);

export const pluginInstallation = sqliteTable(
  "plugin_installation",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    releaseId: text("release_id")
      .notNull()
      .references(() => pluginRelease.id, { onDelete: "restrict" }),
    pluginId: text("plugin_id").notNull(),
    version: text("version").notNull(),
    status: text("status")
      .$type<PluginInstallationStatus>()
      .default("pending_consent")
      .notNull(),
    grantedCapabilities: text("granted_capabilities", { mode: "json" })
      .$type<string[]>()
      .notNull(),
    trustHash: text("trust_hash").notNull(),
    settings: text("settings", { mode: "json" })
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    installedBy: text("installed_by"),
    lastError: text("last_error"),
    disabledAt: integer("disabled_at", { mode: "timestamp_ms" }),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_plugin_installation_store_plugin").on(
      table.storeId,
      table.pluginId
    ),
    index("ix_plugin_installation_store_status").on(
      table.storeId,
      table.status
    ),
    index("ix_plugin_installation_release").on(table.releaseId),
  ]
);

export const pluginConsent = sqliteTable(
  "plugin_consent",
  {
    id: text("id").primaryKey().notNull(),
    installationId: text("installation_id")
      .notNull()
      .references(() => pluginInstallation.id, { onDelete: "cascade" }),
    releaseId: text("release_id")
      .notNull()
      .references(() => pluginRelease.id, { onDelete: "restrict" }),
    capabilities: text("capabilities", { mode: "json" })
      .$type<string[]>()
      .notNull(),
    trustHash: text("trust_hash").notNull(),
    acceptedBy: text("accepted_by").notNull(),
    acceptedAt: integer("accepted_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
  },
  (table) => [
    index("ix_plugin_consent_installation").on(table.installationId),
  ]
);

/** Plugin-private key/value store, scoped by installation. */
export const pluginKv = sqliteTable(
  "plugin_kv",
  {
    installId: text("install_id")
      .notNull()
      .references(() => pluginInstallation.id, { onDelete: "cascade" }),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: text("value", { mode: "json" }).$type<unknown>(),
    revision: integer("revision").default(1).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.installId, table.key] }),
    index("ix_plugin_kv_store").on(table.storeId),
  ]
);

/** Plugin-private document collections. */
export const pluginDocument = sqliteTable(
  "plugin_document",
  {
    installId: text("install_id")
      .notNull()
      .references(() => pluginInstallation.id, { onDelete: "cascade" }),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    collection: text("collection").notNull(),
    docId: text("doc_id").notNull(),
    data: text("data", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    revision: integer("revision").default(1).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.installId, table.collection, table.docId],
    }),
    index("ix_plugin_document_store").on(table.storeId),
  ]
);

export const pluginDocumentIndex = sqliteTable(
  "plugin_document_index",
  {
    id: text("id").primaryKey().notNull(),
    installId: text("install_id")
      .notNull()
      .references(() => pluginInstallation.id, { onDelete: "cascade" }),
    collection: text("collection").notNull(),
    field: text("field").notNull(),
    valueText: text("value_text"),
    valueNum: integer("value_num"),
    docId: text("doc_id").notNull(),
  },
  (table) => [
    index("ix_plugin_document_index_lookup").on(
      table.installId,
      table.collection,
      table.field,
      table.valueText
    ),
    index("ix_plugin_document_index_num").on(
      table.installId,
      table.collection,
      table.field,
      table.valueNum
    ),
  ]
);

export const pluginInvocation = sqliteTable(
  "plugin_invocation",
  {
    id: text("id").primaryKey().notNull(),
    requestId: text("request_id"),
    storeId: text("store_id").notNull(),
    installId: text("install_id").notNull(),
    pluginId: text("plugin_id").notNull(),
    pluginVersion: text("plugin_version").notNull(),
    hook: text("hook").notNull(),
    status: text("status")
      .$type<PluginInvocationStatus>()
      .notNull(),
    durationMs: integer("duration_ms"),
    cpuMs: integer("cpu_ms"),
    subRequests: integer("sub_requests"),
    errorCode: text("error_code"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
  },
  (table) => [
    index("ix_plugin_invocation_store_created").on(
      table.storeId,
      table.createdAt
    ),
    index("ix_plugin_invocation_install_created").on(
      table.installId,
      table.createdAt
    ),
    index("ix_plugin_invocation_hook").on(table.hook),
  ]
);

/**
 * Durable delivery row for async action hooks. The unique
 * (installation_id, event_id) index makes outbox re-fan-out idempotent.
 */
export const pluginDelivery = sqliteTable(
  "plugin_delivery",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    installationId: text("installation_id")
      .notNull()
      .references(() => pluginInstallation.id, { onDelete: "cascade" }),
    eventId: text("event_id").notNull(),
    eventType: text("event_type").notNull(),
    event: text("event", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    status: text("status")
      .$type<PluginDeliveryStatus>()
      .default("pending")
      .notNull(),
    attempts: integer("attempts").default(0).notNull(),
    nextAttemptAt: integer("next_attempt_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    lastAttemptAt: integer("last_attempt_at", {
      mode: "timestamp_ms",
    }),
    deliveredAt: integer("delivered_at", { mode: "timestamp_ms" }),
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
    uniqueIndex("uq_plugin_delivery_installation_event").on(
      table.installationId,
      table.eventId
    ),
    index("ix_plugin_delivery_status_next").on(
      table.status,
      table.nextAttemptAt
    ),
    index("ix_plugin_delivery_store_status_created").on(
      table.storeId,
      table.status,
      table.createdAt
    ),
  ]
);

export const pluginAuditLog = sqliteTable(
  "plugin_audit_log",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id").notNull(),
    installId: text("install_id"),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    capability: text("capability"),
    detail: text("detail", { mode: "json" })
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
  },
  (table) => [
    index("ix_plugin_audit_store_created").on(
      table.storeId,
      table.createdAt
    ),
    index("ix_plugin_audit_install_created").on(
      table.installId,
      table.createdAt
    ),
  ]
);
