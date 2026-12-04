import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { PluginManifestDocument } from "@edgecart/contract";
import type {
  MarketplaceAttestationEnvelope,
  MarketplaceChannel,
  MarketplacePublisherDetail,
} from "@edgecart/marketplace-contract";
import { store } from "./store";
import { pluginInstallation } from "./plugin";

export const MARKETPLACE_CONNECTION_STATUSES = [
  "active",
  "reauth_required",
  "revoked",
  "disconnected",
] as const;
export type MarketplaceConnectionStatus =
  (typeof MARKETPLACE_CONNECTION_STATUSES)[number];

export const MARKETPLACE_CONNECT_ATTEMPT_STATUSES = [
  "pending",
  "approved",
  "denied",
  "expired",
  "cancelled",
] as const;
export type MarketplaceConnectAttemptStatus =
  (typeof MARKETPLACE_CONNECT_ATTEMPT_STATUSES)[number];

export const MARKETPLACE_UPDATE_STATUSES = [
  "available",
  "dismissed",
  "applied",
  "superseded",
  "blocked",
] as const;
export type MarketplaceUpdateStatus =
  (typeof MARKETPLACE_UPDATE_STATUSES)[number];

export const MARKETPLACE_UPDATE_KINDS = [
  "upgrade",
  "revoked",
  "incompatible",
] as const;
export type MarketplaceUpdateKind =
  (typeof MARKETPLACE_UPDATE_KINDS)[number];

export const MARKETPLACE_REVOCATION_STATUSES = [
  "pending",
  "applied",
  "ignored",
  "failed",
] as const;
export type MarketplaceRevocationStatus =
  (typeof MARKETPLACE_REVOCATION_STATUSES)[number];

/** One authorized marketplace connection per store in v1. */
export const storeMarketplaceConnection = sqliteTable(
  "store_marketplace_connection",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    marketplaceOrigin: text("marketplace_origin").notNull(),
    remoteConnectionId: text("remote_connection_id"),
    status: text("status")
      .$type<MarketplaceConnectionStatus>()
      .default("active")
      .notNull(),
    scopes: text("scopes", { mode: "json" })
      .$type<string[]>()
      .default([])
      .notNull(),
    accessTokenCipher: text("access_token_cipher"),
    refreshTokenCipher: text("refresh_token_cipher"),
    accessExpiresAt: integer("access_expires_at", { mode: "timestamp_ms" }),
    refreshExpiresAt: integer("refresh_expires_at", { mode: "timestamp_ms" }),
    refreshLockUntil: integer("refresh_lock_until", { mode: "timestamp_ms" }),
    revocationCursor: integer("revocation_cursor").default(0).notNull(),
    telemetryEnabled: integer("telemetry_enabled", { mode: "boolean" })
      .default(false)
      .notNull(),
    syncIntervalMinutes: integer("sync_interval_minutes").default(15).notNull(),
    lastSyncAt: integer("last_sync_at", { mode: "timestamp_ms" }),
    nextSyncAt: integer("next_sync_at", { mode: "timestamp_ms" }),
    lastError: text("last_error"),
    connectedBy: text("connected_by"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_store_marketplace_connection_store").on(table.storeId),
    index("ix_store_marketplace_connection_sync").on(
      table.status,
      table.nextSyncAt
    ),
  ]
);

/** Short-lived device-flow attempts; the device code is encrypted at rest. */
export const storeMarketplaceConnectAttempt = sqliteTable(
  "store_marketplace_connect_attempt",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    marketplaceOrigin: text("marketplace_origin").notNull(),
    deviceCodeCipher: text("device_code_cipher").notNull(),
    userCode: text("user_code").notNull(),
    verificationUri: text("verification_uri").notNull(),
    intervalSeconds: integer("interval_seconds").default(5).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    status: text("status")
      .$type<MarketplaceConnectAttemptStatus>()
      .default("pending")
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
    index("ix_store_marketplace_attempt_store_status").on(
      table.storeId,
      table.status,
      table.expiresAt
    ),
  ]
);

/** Immutable cache of a remote release imported (or about to be imported). */
export const pluginMarketplaceRelease = sqliteTable(
  "plugin_marketplace_release",
  {
    id: text("id").primaryKey().notNull(),
    marketplaceOrigin: text("marketplace_origin").notNull(),
    remoteReleaseId: text("remote_release_id").notNull(),
    remoteListingId: text("remote_listing_id").notNull(),
    pluginId: text("plugin_id").notNull(),
    version: text("version").notNull(),
    channel: text("channel").$type<MarketplaceChannel>().notNull(),
    manifest: text("manifest", { mode: "json" })
      .$type<PluginManifestDocument>()
      .notNull(),
    manifestHash: text("manifest_hash").notNull(),
    trustHash: text("trust_hash").notNull(),
    bundleHash: text("bundle_hash").notNull(),
    bundleSize: integer("bundle_size").notNull(),
    publisher: text("publisher", { mode: "json" })
      .$type<MarketplacePublisherDetail>()
      .notNull(),
    publisherSignature: text("publisher_signature").notNull(),
    attestation: text("attestation", { mode: "json" })
      .$type<MarketplaceAttestationEnvelope>()
      .notNull(),
    releaseStatus: text("release_status").notNull(),
    publishedAt: integer("published_at", { mode: "timestamp_ms" }),
    fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_plugin_marketplace_release_remote").on(
      table.marketplaceOrigin,
      table.remoteReleaseId
    ),
    uniqueIndex("uq_plugin_marketplace_release_version").on(
      table.marketplaceOrigin,
      table.pluginId,
      table.version
    ),
    index("ix_plugin_marketplace_release_plugin").on(
      table.marketplaceOrigin,
      table.pluginId
    ),
  ]
);

/** One available update row per store/plugin. */
export const pluginMarketplaceUpdate = sqliteTable(
  "plugin_marketplace_update",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    pluginId: text("plugin_id").notNull(),
    installationId: text("installation_id").references(
      () => pluginInstallation.id,
      { onDelete: "set null" }
    ),
    currentReleaseId: text("current_release_id"),
    currentVersion: text("current_version").notNull(),
    availableCacheId: text("available_cache_id").references(
      () => pluginMarketplaceRelease.id,
      { onDelete: "set null" }
    ),
    availableReleaseId: text("available_release_id"),
    availableVersion: text("available_version"),
    channel: text("channel").$type<MarketplaceChannel>().default("stable").notNull(),
    updateKind: text("update_kind")
      .$type<MarketplaceUpdateKind>()
      .default("upgrade")
      .notNull(),
    trustChanged: integer("trust_changed", { mode: "boolean" })
      .default(false)
      .notNull(),
    newCapabilities: text("new_capabilities", { mode: "json" })
      .$type<string[]>()
      .default([])
      .notNull(),
    blockedReason: text("blocked_reason"),
    status: text("status")
      .$type<MarketplaceUpdateStatus>()
      .default("available")
      .notNull(),
    discoveredAt: integer("discovered_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    checkedAt: integer("checked_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    dismissedAt: integer("dismissed_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_plugin_marketplace_update_store_plugin").on(
      table.storeId,
      table.pluginId
    ),
    index("ix_plugin_marketplace_update_store_status").on(
      table.storeId,
      table.status
    ),
  ]
);

/** Per-store receipt for the signed revocation feed. */
export const pluginMarketplaceRevocation = sqliteTable(
  "plugin_marketplace_revocation",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    marketplaceOrigin: text("marketplace_origin").notNull(),
    seq: integer("seq").notNull(),
    remoteReleaseId: text("remote_release_id").notNull(),
    pluginId: text("plugin_id").notNull(),
    version: text("version").notNull(),
    action: text("action").notNull(),
    reasonCode: text("reason_code"),
    reason: text("reason"),
    effectiveAt: integer("effective_at", { mode: "timestamp_ms" }),
    receivedAt: integer("received_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    appliedAt: integer("applied_at", { mode: "timestamp_ms" }),
    status: text("status")
      .$type<MarketplaceRevocationStatus>()
      .default("pending")
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_plugin_marketplace_revocation_seq").on(
      table.storeId,
      table.marketplaceOrigin,
      table.seq
    ),
    index("ix_plugin_marketplace_revocation_status").on(
      table.storeId,
      table.status
    ),
  ]
);
