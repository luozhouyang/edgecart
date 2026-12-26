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
import type { AuditData, PluginEventData, PluginManifestDocument, PluginSettings, PluginStorageData, CommerceRule, CommerceRuleKind, Metadata, MetadataValue } from "@edgecart/contract";

// Storage shape for the marketplace attestation. The marketplace kernel parses
// and verifies it before use; keeping the structural type here avoids a
// commerce-core -> marketplace-contract dependency edge.
export interface MarketplaceAttestationEnvelope {
  kid: string;
  payload: {
    scan: { verdict: string };
    [key: string]: unknown;
  };
  signature: string;
}
import { PLUGIN_INSTALLATION_STATUSES, PLUGIN_DELIVERY_STATUSES, PLUGIN_INVOCATION_STATUSES, PLUGIN_PUBLISHER_STATUSES, PLUGIN_REVIEW_STATUSES, COMMERCE_RULE_STATUSES, type PluginInstallationStatus, type PluginDeliveryStatus, type PluginInvocationStatus, type PluginPublisherStatus, type PluginReviewStatus, type CommerceRuleStatus } from "@edgecart/contract";

/**
 * Plugin control plane.
 *
 * Releases are immutable: a given (plugin_id, version) row is never rewritten.
 * Installations are per store and point at one release; capabilities are
 * granted explicitly and recorded as a consent row.
 */







/** A plugin publisher identity and its Ed25519 signing key (SPKI base64). */
export const pluginPublisher = sqliteTable(
  "plugin_publisher",
  {
    id: text("id").primaryKey().notNull(),
    name: text("name").notNull(),
    email: text("email"),
    homepage: text("homepage"),
    publicKey: text("public_key").notNull(),
    status: text("status")
      .$type<PluginPublisherStatus>()
      .default("active")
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
    uniqueIndex("uq_plugin_publisher_name").on(table.name),
    index("ix_plugin_publisher_status").on(table.status),
  ]
);

/** Hashed publishing API keys; the raw key is shown once at creation. */
export const pluginPublisherKey = sqliteTable(
  "plugin_publisher_key",
  {
    id: text("id").primaryKey().notNull(),
    publisherId: text("publisher_id")
      .notNull()
      .references(() => pluginPublisher.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    keyHash: text("key_hash").notNull(),
    prefix: text("prefix").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_plugin_publisher_key_hash").on(table.keyHash),
    index("ix_plugin_publisher_key_publisher").on(table.publisherId),
  ]
);

export const pluginRelease = sqliteTable(
  "plugin_release",
  {
    id: text("id").primaryKey().notNull(),
    pluginId: text("plugin_id").notNull(),
    version: text("version").notNull(),
    manifest: text("manifest", { mode: "json" })
      .$type<PluginManifestDocument>()
      .notNull(),
    trustHash: text("trust_hash").notNull(),
    manifestHash: text("manifest_hash"),
    source: text("source").$type<"local" | "marketplace">().default("local").notNull(),
    bundleKey: text("bundle_key").notNull(),
    bundleHash: text("bundle_hash").notNull(),
    signature: text("signature"),
    publisherId: text("publisher_id").references(() => pluginPublisher.id, {
      onDelete: "set null",
    }),
    marketplaceOrigin: text("marketplace_origin"),
    marketplaceReleaseId: text("marketplace_release_id"),
    marketplaceListingId: text("marketplace_listing_id"),
    marketplacePublisherId: text("marketplace_publisher_id"),
    marketplacePublisherNamespace: text("marketplace_publisher_namespace"),
    marketplaceAttestation: text("marketplace_attestation", { mode: "json" })
      .$type<MarketplaceAttestationEnvelope>(),
    marketplaceAttestationKid: text("marketplace_attestation_kid"),
    marketplaceAttestationSignature: text("marketplace_attestation_signature"),
    marketplacePublishedAt: integer("marketplace_published_at", {
      mode: "timestamp_ms",
    }),
    /** @deprecated Historical yank/revocation fence; no new writes. */
    marketplaceRevokedAt: integer("marketplace_revoked_at", {
      mode: "timestamp_ms",
    }),
    /** @deprecated Historical yank/revocation fence; no new writes. */
    marketplaceRevocationEpoch: integer("marketplace_revocation_epoch")
      .default(0)
      .notNull(),
    /** @deprecated Historical yank/revocation fence; no new writes. */
    marketplaceRevocationSeq: integer("marketplace_revocation_seq"),
    /** @deprecated Historical yank/revocation fence; no new writes. */
    yankSource: text("yank_source").$type<
      "operator" | "publisher" | "marketplace"
    >(),
    /** @deprecated Historical yank/revocation fence; no new writes. */
    yankReason: text("yank_reason"),
    reviewStatus: text("review_status")
      .$type<PluginReviewStatus>()
      .default("approved")
      .notNull(),
    publishedAt: integer("published_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    /** @deprecated Historical yank/revocation fence; no new writes. */
    yankedAt: integer("yanked_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_plugin_release_plugin_version").on(
      table.pluginId,
      table.version
    ),
    index("ix_plugin_release_plugin").on(table.pluginId),
    index("ix_plugin_release_trust").on(table.trustHash),
    index("ix_plugin_release_review").on(table.reviewStatus),
    index("ix_plugin_release_publisher").on(table.publisherId),
    uniqueIndex("uq_plugin_release_marketplace_remote").on(
      table.marketplaceOrigin,
      table.marketplaceReleaseId
    ),
    index("ix_plugin_release_source").on(table.source),
  ]
);

/** Review trail for registry releases. One row per review round. */
export const pluginReview = sqliteTable(
  "plugin_review",
  {
    id: text("id").primaryKey().notNull(),
    releaseId: text("release_id")
      .notNull()
      .references(() => pluginRelease.id, { onDelete: "cascade" }),
    status: text("status").$type<PluginReviewStatus>().notNull(),
    reviewerId: text("reviewer_id"),
    note: text("note"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
  },
  (table) => [
    index("ix_plugin_review_release").on(table.releaseId),
    index("ix_plugin_review_status").on(table.status),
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
    channel: text("channel").$type<"stable" | "prerelease">().default("stable").notNull(),
    grantedCapabilities: text("granted_capabilities", { mode: "json" })
      .$type<string[]>()
      .notNull(),
    trustHash: text("trust_hash").notNull(),
    settings: text("settings", { mode: "json" })
      .$type<PluginSettings>()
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
    // A plugin key may hold any JSON value, not only an object.
    value: text("value", { mode: "json" }).$type<MetadataValue>(),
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
      .$type<PluginStorageData>()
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
    index("ix_plugin_invocation_created").on(table.createdAt),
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
      .$type<PluginEventData>()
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
    index("ix_plugin_delivery_status_created").on(
      table.status,
      table.createdAt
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
      .$type<AuditData>()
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
    index("ix_plugin_audit_created").on(table.createdAt),
  ]
);

/**
 * Versioned commerce rule sets (P5). Discount and checkout rules share this
 * table via `kind`; each store may have at most one active version per kind.
 * Activation is a transaction that archives the previous active row.
 */
export const commerceRuleSet = sqliteTable(
  "commerce_rule_set",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    kind: text("kind").$type<CommerceRuleKind>().notNull(),
    version: integer("version").notNull(),
    status: text("status")
      .$type<CommerceRuleStatus>()
      .default("draft")
      .notNull(),
    rules: text("rules", { mode: "json" })
      .$type<CommerceRule[]>()
      .notNull(),
    createdBy: text("created_by"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_commerce_rule_set_store_kind_version").on(
      table.storeId,
      table.kind,
      table.version
    ),
    index("ix_commerce_rule_set_store_kind_status").on(
      table.storeId,
      table.kind,
      table.status
    ),
  ]
);

/**
 * Monthly invocation counters for quotas and future metering.
 *
 * `install_id` is deliberately not a foreign key: usage is historical
 * accounting and must survive an uninstall (which hard-deletes the
 * installation so the same plugin can be installed again).
 */
export const pluginUsage = sqliteTable(
  "plugin_usage",
  {
    installId: text("install_id").notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    period: text("period").notNull(),
    invocations: integer("invocations").default(0).notNull(),
    errors: integer("errors").default(0).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.installId, table.period] }),
    index("ix_plugin_usage_store_period").on(table.storeId, table.period),
  ]
);

/**
 * Short-lived control-plane lock per store. Install/upgrade/enable take this
 * lease before reading capacity, making the "count active plugins, then write"
 * sequence serializable without holding a D1 transaction open.
 * Expired leases are reclaimable so a crashed request cannot deadlock the
 * store.
 */
export const pluginStoreLock = sqliteTable(
  "plugin_store_lock",
  {
    storeId: text("store_id")
      .primaryKey()
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("ix_plugin_store_lock_expires").on(table.expiresAt)]
);

/**
 * Fixed-window rate-limit buckets for the public publisher API (`/v1`).
 * Buckets are keyed by a hash of the client identity and route, never the raw
 * IP or API key. Expired rows are purged by the scheduled maintenance job.
 */
export const pluginRateLimit = sqliteTable(
  "plugin_rate_limit",
  {
    bucket: text("bucket").primaryKey().notNull(),
    windowStart: integer("window_start").notNull(),
    count: integer("count").default(0).notNull(),
  },
  (table) => [index("ix_plugin_rate_limit_window").on(table.windowStart)]
);

