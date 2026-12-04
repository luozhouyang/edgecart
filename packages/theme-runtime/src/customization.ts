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

export interface PublishThemeTemplatesInput {
  storeId: string;
  installationId: string;
  templates: Partial<Record<ThemeTemplateKey, unknown>>;
  knownSectionTypes?: readonly string[];
  knownSlots?: readonly string[];
  actorId?: string;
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

  const existingOverrides =
    installation.templateOverrides !== null &&
    typeof installation.templateOverrides === "object" &&
    !Array.isArray(installation.templateOverrides)
      ? installation.templateOverrides
      : {};
  const mergedOverrides = { ...existingOverrides, ...overrides };

  const [updated] = await db
    .update(themeInstallation)
    .set({
      templateOverrides: mergedOverrides,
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
