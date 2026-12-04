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
  validateThemeSettings,
  type ThemeTemplate,
  type ThemeTemplateKey,
} from "@edgecart/theme-sdk";
import type { ActiveTheme, ThemeCache } from "./types";

const ACTIVE_CACHE_KEY = (storeId: string) => `theme:active:${storeId}`;
const ACTIVE_CACHE_TTL_SECONDS = 60;

export function warnOnUnsupportedExtends(
  manifest: { extends?: string },
  label: string
): void {
  if (!manifest.extends) return;
  console.warn(
    `[theme-runtime] ${label} declares extends=${manifest.extends}; inheritance is not supported and is ignored`
  );
}

function templatesOf(
  value: unknown
): Partial<Record<ThemeTemplateKey, ThemeTemplate>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Partial<Record<ThemeTemplateKey, ThemeTemplate>>;
}

function buildActiveTheme(
  installation: ThemeInstallationRow,
  release: ThemeReleaseRow
): ActiveTheme {
  const manifest = parseThemeManifest(release.manifest);
  warnOnUnsupportedExtends(manifest, `${release.themeId}@${release.version}`);
  const validation = validateThemeSettings(
    manifest.settings,
    installation.settings
  );
  return {
    source: "installed",
    installationId: installation.id,
    releaseId: release.id,
    themeId: release.themeId,
    version: release.version,
    manifest,
    settings: validation.ok ? validation.values : {},
    templates: {
      ...templatesOf(release.templates),
      ...templatesOf(installation.templateOverrides),
    },
    assetBaseUrl: `/api/storefront/themes/${release.id}/assets`,
  };
}

export interface ResolveThemeInstallationInput {
  storeId: string;
  installationId: string;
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

  return buildActiveTheme(installation, release);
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
