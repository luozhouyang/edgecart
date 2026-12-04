import { and, eq } from "drizzle-orm";
import {
  themeInstallation,
  type CommerceDatabase,
  type ThemeInstallationRow,
} from "@edgecart/commerce-core";
import {
  THEME_LAYOUT_TEMPLATE,
  THEME_PAGE_TYPES,
  mergeThemeTemplates,
  parseThemeManifest,
  parseThemeTemplate,
  validateThemeSettings,
  type ThemeTemplate,
  type ThemeTemplateKey,
} from "@edgecart/theme-sdk";
import { ThemeError } from "./errors";
import { requireInstallation } from "./install";
import { requireRelease } from "./release";
import type { ThemeCache } from "./types";

const ACTIVE_CACHE_KEY = (storeId: string) => `theme:active:${storeId}`;
const TEMPLATE_KEYS = new Set<string>([
  ...THEME_PAGE_TYPES,
  THEME_LAYOUT_TEMPLATE,
]);

export interface UpdateThemeSettingsInput {
  storeId: string;
  installationId: string;
  settings: Record<string, unknown>;
  mode: "draft" | "publish";
  actorId?: string;
}

export async function updateThemeSettings(
  db: CommerceDatabase,
  cache: ThemeCache,
  input: UpdateThemeSettingsInput
): Promise<ThemeInstallationRow> {
  const installation = await requireInstallation(
    db,
    input.storeId,
    input.installationId
  );
  const release = await requireRelease(
    db,
    input.storeId,
    installation.releaseId
  );
  const manifest = parseThemeManifest(release.manifest);
  const validation = validateThemeSettings(
    manifest.settings,
    input.settings
  );
  if (!validation.ok) {
    throw new ThemeError(
      "theme_invalid_settings",
      validation.errors.join("; ")
    );
  }

  const published = input.mode === "publish";
  const [updated] = await db
    .update(themeInstallation)
    .set({
      ...(published
        ? { settings: validation.values, draftSettings: null }
        : { draftSettings: validation.values }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(themeInstallation.id, installation.id),
        eq(themeInstallation.storeId, input.storeId)
      )
    )
    .returning();
  if (!updated) {
    throw new ThemeError(
      "theme_not_installed",
      "Theme installation not found"
    );
  }
  if (published) {
    await cache.delete(ACTIVE_CACHE_KEY(input.storeId));
  }
  return updated;
}

export type ThemeTemplateSaveMode = "draft" | "publish";

export interface PublishThemeTemplatesInput {
  storeId: string;
  installationId: string;
  templates: Partial<Record<ThemeTemplateKey, unknown>>;
  mode?: ThemeTemplateSaveMode;
  knownSectionTypes?: readonly string[];
  knownSlots?: readonly string[];
  actorId?: string;
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function removeKeys(
  value: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  const next = { ...value };
  for (const key of keys) delete next[key];
  return next;
}

export async function publishThemeTemplates(
  db: CommerceDatabase,
  cache: ThemeCache,
  input: PublishThemeTemplatesInput
): Promise<ThemeInstallationRow> {
  const installation = await requireInstallation(
    db,
    input.storeId,
    input.installationId
  );
  const release = await requireRelease(
    db,
    input.storeId,
    installation.releaseId
  );
  const releaseTemplates = release.templates as Record<string, unknown>;

  const overrides: Record<string, unknown> = {};
  for (const [rawKey, value] of Object.entries(input.templates)) {
    if (!TEMPLATE_KEYS.has(rawKey)) {
      throw new ThemeError(
        "theme_invalid_template",
        `Unknown template ${rawKey}`
      );
    }
    const key = rawKey as ThemeTemplateKey;
    const override = parseThemeTemplate(key, value, {
      knownSectionTypes: input.knownSectionTypes,
    });

    if (input.knownSlots !== undefined) {
      for (const section of override.sections) {
        if (section.type !== "plugin-slot") continue;
        const slot = section.settings?.slot;
        if (
          typeof slot !== "string" ||
          !input.knownSlots.includes(slot)
        ) {
          throw new ThemeError(
            "theme_invalid_template",
            `Unknown plugin slot ${String(slot)}`
          );
        }
      }
    }

    let base: ThemeTemplate | undefined;
    const baseValue = releaseTemplates[key];
    if (baseValue !== undefined) {
      base = parseThemeTemplate(key, baseValue);
    }
    overrides[key] = mergeThemeTemplates(base, override);
  }

  const mode = input.mode ?? "publish";
  const publishedOverrides = recordOf(installation.templateOverrides);
  const draftOverrides = recordOf(installation.draftTemplateOverrides);
  const changedKeys = Object.keys(overrides);

  const [updated] = await db
    .update(themeInstallation)
    .set(
      mode === "draft"
        ? {
            draftTemplateOverrides: {
              ...draftOverrides,
              ...overrides,
            },
            updatedAt: new Date(),
          }
        : {
            templateOverrides: {
              ...publishedOverrides,
              ...overrides,
            },
            draftTemplateOverrides: (() => {
              const remaining = removeKeys(draftOverrides, changedKeys);
              return Object.keys(remaining).length > 0 ? remaining : null;
            })(),
            updatedAt: new Date(),
          }
    )
    .where(
      and(
        eq(themeInstallation.id, installation.id),
        eq(themeInstallation.storeId, input.storeId)
      )
    )
    .returning();
  if (!updated) {
    throw new ThemeError(
      "theme_not_installed",
      "Theme installation not found"
    );
  }
  if (mode === "publish") {
    await cache.delete(ACTIVE_CACHE_KEY(input.storeId));
  }
  return updated;
}

export interface DiscardThemeDraftInput {
  storeId: string;
  installationId: string;
  actorId?: string;
}

export async function discardThemeDraft(
  db: CommerceDatabase,
  _cache: ThemeCache,
  input: DiscardThemeDraftInput
): Promise<ThemeInstallationRow> {
  await requireInstallation(db, input.storeId, input.installationId);
  const [updated] = await db
    .update(themeInstallation)
    .set({
      draftSettings: null,
      draftTemplateOverrides: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(themeInstallation.id, input.installationId),
        eq(themeInstallation.storeId, input.storeId)
      )
    )
    .returning();
  if (!updated) {
    throw new ThemeError(
      "theme_not_installed",
      "Theme installation not found"
    );
  }
  return updated;
}

export interface RollbackThemeCustomizationInput {
  storeId: string;
  installationId: string;
  actorId?: string;
}

export async function rollbackThemeCustomization(
  db: CommerceDatabase,
  cache: ThemeCache,
  input: RollbackThemeCustomizationInput
): Promise<ThemeInstallationRow> {
  const installation = await requireInstallation(
    db,
    input.storeId,
    input.installationId
  );
  const [updated] = await db
    .update(themeInstallation)
    .set({
      settings: {},
      draftSettings: null,
      templateOverrides: null,
      draftTemplateOverrides: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(themeInstallation.id, installation.id),
        eq(themeInstallation.storeId, input.storeId)
      )
    )
    .returning();
  if (!updated) {
    throw new ThemeError(
      "theme_not_installed",
      "Theme installation not found"
    );
  }
  await cache.delete(ACTIVE_CACHE_KEY(input.storeId));
  return updated;
}
