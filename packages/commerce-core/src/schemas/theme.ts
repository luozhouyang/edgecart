import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { store } from "./store";

export const THEME_RELEASE_STATUSES = [
  "approved",
  "pending",
  "rejected",
  "yanked",
] as const;
export type ThemeReleaseStatus = (typeof THEME_RELEASE_STATUSES)[number];

export const THEME_INSTALLATION_STATUSES = [
  "pending_consent",
  "installed",
  "active",
  "inactive",
  "error",
] as const;
export type ThemeInstallationStatus =
  (typeof THEME_INSTALLATION_STATUSES)[number];

export const themeRelease = sqliteTable(
  "theme_release",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    themeId: text("theme_id").notNull(),
    version: text("version").notNull(),
    manifest: text("manifest", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    templates: text("templates", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull(),
    trustHash: text("trust_hash").notNull(),
    manifestHash: text("manifest_hash").notNull(),
    bundleKey: text("bundle_key").notNull(),
    bundleHash: text("bundle_hash").notNull(),
    signature: text("signature"),
    reviewStatus: text("review_status")
      .$type<ThemeReleaseStatus>()
      .default("approved")
      .notNull(),
    publishedAt: integer("published_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    yankedAt: integer("yanked_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_theme_release_store_theme_version").on(
      table.storeId,
      table.themeId,
      table.version
    ),
    index("ix_theme_release_store").on(table.storeId),
    index("ix_theme_release_theme").on(table.themeId),
    index("ix_theme_release_bundle").on(table.bundleHash),
  ]
);

export const themeAsset = sqliteTable(
  "theme_asset",
  {
    id: text("id").primaryKey().notNull(),
    releaseId: text("release_id")
      .notNull()
      .references(() => themeRelease.id, { onDelete: "cascade" }),
    path: text("path").notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    hash: text("hash").notNull(),
    r2Key: text("r2_key").notNull(),
  },
  (table) => [
    uniqueIndex("uq_theme_asset_release_path").on(
      table.releaseId,
      table.path
    ),
    index("ix_theme_asset_release").on(table.releaseId),
  ]
);

export const themeInstallation = sqliteTable(
  "theme_installation",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    releaseId: text("release_id")
      .notNull()
      .references(() => themeRelease.id, { onDelete: "restrict" }),
    previousReleaseId: text("previous_release_id"),
    themeId: text("theme_id").notNull(),
    version: text("version").notNull(),
    previousVersion: text("previous_version"),
    status: text("status")
      .$type<ThemeInstallationStatus>()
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
    draftSettings: text("draft_settings", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
    templateOverrides: text("template_overrides", { mode: "json" }).$type<
      Record<string, unknown>
    >(),
    draftTemplateOverrides: text("draft_template_overrides", {
      mode: "json",
    }).$type<Record<string, unknown>>(),
    installedBy: text("installed_by"),
    lastError: text("last_error"),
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
    uniqueIndex("uq_theme_installation_store_theme")
      .on(table.storeId, table.themeId)
      .where(sql`deleted_at is null`),
    uniqueIndex("uq_theme_installation_store_active")
      .on(table.storeId)
      .where(sql`status = 'active'`),
    index("ix_theme_installation_store_status").on(
      table.storeId,
      table.status
    ),
    index("ix_theme_installation_release").on(table.releaseId),
  ]
);

export const themeConsent = sqliteTable(
  "theme_consent",
  {
    id: text("id").primaryKey().notNull(),
    installationId: text("installation_id")
      .notNull()
      .references(() => themeInstallation.id, { onDelete: "cascade" }),
    releaseId: text("release_id")
      .notNull()
      .references(() => themeRelease.id, { onDelete: "restrict" }),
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
    index("ix_theme_consent_installation").on(table.installationId),
  ]
);

/** The single active theme pointer for a store. */
export const storeTheme = sqliteTable("store_theme", {
  storeId: text("store_id")
    .primaryKey()
    .notNull()
    .references(() => store.id, { onDelete: "cascade" }),
  installationId: text("installation_id")
    .notNull()
    .references(() => themeInstallation.id, { onDelete: "restrict" }),
  previousInstallationId: text("previous_installation_id"),
  activatedAt: integer("activated_at", { mode: "timestamp_ms" })
    .default(sql`(unixepoch() * 1000)`)
    .notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .default(sql`(unixepoch() * 1000)`)
    .$onUpdate(() => new Date())
    .notNull(),
});

export type ThemeReleaseRow = typeof themeRelease.$inferSelect;
export type ThemeReleaseInsert = typeof themeRelease.$inferInsert;
export type ThemeAssetRow = typeof themeAsset.$inferSelect;
export type ThemeAssetInsert = typeof themeAsset.$inferInsert;
export type ThemeInstallationRow = typeof themeInstallation.$inferSelect;
export type ThemeInstallationInsert = typeof themeInstallation.$inferInsert;
export type ThemeConsentRow = typeof themeConsent.$inferSelect;
export type ThemeConsentInsert = typeof themeConsent.$inferInsert;
export type StoreThemeRow = typeof storeTheme.$inferSelect;
export type StoreThemeInsert = typeof storeTheme.$inferInsert;
