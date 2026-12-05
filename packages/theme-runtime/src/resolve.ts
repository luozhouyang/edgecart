import { and, eq, isNull } from "drizzle-orm";
import {
  storeTheme,
  themeInstallation,
  themeRelease,
  type CommerceDatabase,
  type ThemeInstallationRow,
  type ThemeReleaseRow,
} from "@edgecart/commerce-core";
import {
  parseThemeManifest,
  parseThemeTemplate,
  validateThemeSettings,
  THEME_LAYOUT_TEMPLATE,
  THEME_PAGE_TYPES,
  type ThemeManifest,
  type ThemeTemplate,
  type ThemeTemplateKey,
} from "@edgecart/theme-sdk";
import type { ActiveTheme, ThemeCache } from "./types";

const ACTIVE_CACHE_KEY = (storeId: string) => `theme:active:${storeId}`;
const ACTIVE_CACHE_TTL_SECONDS = 60;
const TEMPLATE_KEYS = new Set<string>([
  ...THEME_PAGE_TYPES,
  THEME_LAYOUT_TEMPLATE,
]);

const warnedUnsupportedExtends = new Set<string>();

export function warnOnUnsupportedExtends(
  manifest: { extends?: string },
  label: string
): void {
  if (!manifest.extends || warnedUnsupportedExtends.has(label)) return;
  if (warnedUnsupportedExtends.size >= 500) warnedUnsupportedExtends.clear();
  warnedUnsupportedExtends.add(label);
  console.warn(
    `[theme-runtime] ${label} declares extends=${manifest.extends}; inheritance is not supported and is ignored`
  );
}

interface BuildActiveThemeOptions {
  useDraft?: boolean;
}

/**
 * Stored templates are validated on write, but the database can still contain
 * stale or corrupted JSON. Parse each known key independently and drop bad
 * entries; the baseline merge in the storefront keeps those routes renderable.
 */
function templatesOf(
  value: unknown,
  label: string,
  fallback: Partial<Record<ThemeTemplateKey, ThemeTemplate>> = {}
): Partial<Record<ThemeTemplateKey, ThemeTemplate>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return fallback;
  }
  const templates: Partial<Record<ThemeTemplateKey, ThemeTemplate>> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!TEMPLATE_KEYS.has(key)) {
      console.warn(
        `[theme-runtime] ignoring unknown stored template ${key} for ${label}`
      );
      continue;
    }
    try {
      templates[key as ThemeTemplateKey] = parseThemeTemplate(
        key as ThemeTemplateKey,
        raw
      );
    } catch (error) {
      console.warn(
        `[theme-runtime] invalid stored template ${key} for ${label}; ignoring it`,
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  return templates;
}

/**
 * Draft templates are API-validated on write, but stored data can still be
 * stale or corrupted. Parse each draft independently so one bad template
 * cannot break preview rendering; the published/release template for that
 * key remains in place.
 */
function draftTemplatesOf(
  value: unknown,
  installationId: string
): Partial<Record<ThemeTemplateKey, ThemeTemplate>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const templates: Partial<Record<ThemeTemplateKey, ThemeTemplate>> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!TEMPLATE_KEYS.has(key)) {
      console.warn(
        `[theme-runtime] ignoring unknown draft template ${key} for ${installationId}`
      );
      continue;
    }
    try {
      templates[key as ThemeTemplateKey] = parseThemeTemplate(
        key as ThemeTemplateKey,
        raw
      );
    } catch (error) {
      console.warn(
        `[theme-runtime] invalid draft template ${key} for ${installationId}; using the published template`,
        error instanceof Error ? error.message : String(error)
      );
    }
  }
  return templates;
}

function resolveSettings(
  installation: ThemeInstallationRow,
  manifest: ThemeManifest,
  useDraft: boolean
): Record<string, unknown> {
  const draft =
    useDraft && installation.draftSettings ? installation.draftSettings : null;
  const source = draft ?? installation.settings;
  const validation = validateThemeSettings(manifest.settings, source);
  if (validation.ok) return validation.values;
  if (!draft) return {};
  console.warn(
    `[theme-runtime] invalid draft settings for ${installation.id}; using published settings`
  );
  const published = validateThemeSettings(
    manifest.settings,
    installation.settings
  );
  return published.ok ? published.values : {};
}

function buildActiveTheme(
  installation: ThemeInstallationRow,
  release: ThemeReleaseRow,
  options: BuildActiveThemeOptions = {}
): ActiveTheme {
  const manifest = parseThemeManifest(release.manifest);
  warnOnUnsupportedExtends(
    manifest,
    `${release.themeId}@${release.version}`
  );
  const releaseTemplates = templatesOf(
    release.templates,
    `${release.themeId}@${release.version}`
  );
  const publishedTemplates = templatesOf(
    installation.templateOverrides,
    `installation ${installation.id}`
  );
  const draftTemplates = options.useDraft
    ? draftTemplatesOf(installation.draftTemplateOverrides, installation.id)
    : {};
  return {
    source: "installed",
    installationId: installation.id,
    releaseId: release.id,
    themeId: release.themeId,
    version: release.version,
    manifest,
    settings: resolveSettings(installation, manifest, options.useDraft === true),
    templates: {
      ...releaseTemplates,
      ...publishedTemplates,
      ...draftTemplates,
    },
    assetBaseUrl: `/api/storefront/themes/${release.id}/assets`,
  };
}

export interface ResolveThemeInstallationInput {
  storeId: string;
  installationId: string;
  useDraft?: boolean;
}

export async function resolveThemeInstallation(
  db: CommerceDatabase,
  input: ResolveThemeInstallationInput
): Promise<ActiveTheme | null> {
  const [installation] = await db
    .select()
    .from(themeInstallation)
    .where(
      and(
        eq(themeInstallation.id, input.installationId),
        eq(themeInstallation.storeId, input.storeId),
        isNull(themeInstallation.deletedAt)
      )
    )
    .limit(1);
  if (!installation) return null;

  const [release] = await db
    .select()
    .from(themeRelease)
    .where(
      and(
        eq(themeRelease.id, installation.releaseId),
        eq(themeRelease.storeId, input.storeId)
      )
    )
    .limit(1);
  if (!release) return null;

  return buildActiveTheme(installation, release, {
    useDraft: input.useDraft === true,
  });
}

export interface ResolveActiveThemeInput {
  storeId: string;
}

export async function resolveActiveTheme(
  db: CommerceDatabase,
  cache: ThemeCache,
  input: ResolveActiveThemeInput
): Promise<ActiveTheme | null> {
  const cacheKey = ACTIVE_CACHE_KEY(input.storeId);
  const cached = await cache.get(cacheKey);
  if (cached) {
    try {
      return JSON.parse(cached) as ActiveTheme;
    } catch {
      await cache.delete(cacheKey);
    }
  }

  const [pointer] = await db
    .select()
    .from(storeTheme)
    .where(eq(storeTheme.storeId, input.storeId))
    .limit(1);
  if (!pointer) return null;

  const [installation] = await db
    .select()
    .from(themeInstallation)
    .where(
      and(
        eq(themeInstallation.id, pointer.installationId),
        eq(themeInstallation.storeId, input.storeId),
        isNull(themeInstallation.deletedAt)
      )
    )
    .limit(1);
  if (!installation) return null;

  const [release] = await db
    .select()
    .from(themeRelease)
    .where(
      and(
        eq(themeRelease.id, installation.releaseId),
        eq(themeRelease.storeId, input.storeId)
      )
    )
    .limit(1);
  if (!release) return null;

  const theme = buildActiveTheme(installation, release);
  await cache.put(
    cacheKey,
    JSON.stringify(theme),
    ACTIVE_CACHE_TTL_SECONDS
  );
  return theme;
}
