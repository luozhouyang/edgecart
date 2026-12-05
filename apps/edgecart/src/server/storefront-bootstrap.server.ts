import {
  CommerceError,
  authenticatePublishableKey,
  resolveStorefrontConfig,
  type CommerceDatabase,
} from "@edgecart/commerce";
import {
  ThemePreviewError,
  resolveActiveTheme,
  resolveThemeInstallation,
  verifyThemePreviewToken,
  type ActiveTheme,
  type ThemeCache,
} from "@edgecart/theme-runtime";
import { baselineActiveTheme } from "@/lib/theme/builtin";
import type {
  StorefrontBootstrap,
  StorefrontPreview,
} from "@/lib/storefront/bootstrap-types";
import {
  StorefrontNotConfiguredError,
  StorefrontPreviewError,
} from "@/lib/storefront/bootstrap-types";
import { resolveStorefrontLocale } from "@/lib/storefront/locale";
import { logStorefrontTiming } from "@/lib/storefront/timing";
import { getDb } from "@/server/db";
import { themeCache, themePreviewSecret } from "@/server/bindings";
import { createStorefrontReadToken } from "@/server/storefront-read-token";
import { themeEngineEnabled } from "@/server/theme-flags";

const READ_CONTEXT_TTL_MS = 5 * 60 * 1000;

export { StorefrontNotConfiguredError, StorefrontPreviewError };

export interface LoadStorefrontBootstrapInput {
  db?: CommerceDatabase;
  cache?: ThemeCache;
  previewToken?: string | null;
  previewTokenSource?: "url" | "cookie" | "none";
  locale?: string | null;
  host?: string | null;
  engineEnabled?: boolean;
  previewSecret?: string;
}

export interface LoadStorefrontBootstrapResult {
  bootstrap: StorefrontBootstrap;
  previewCookie: "set" | "clear" | null;
}

function storefrontErrorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

function logPreviewTokenFailure(
  error: unknown,
  source: "url" | "cookie" | "none",
  storeId: string
): void {
  if (!(error instanceof ThemePreviewError)) return;
  console.warn("[storefront] preview token rejected", {
    storeId,
    source,
    code: error.code,
  });
}

async function findStorefrontConfig(
  db: CommerceDatabase,
  host?: string | null
) {
  try {
    return await resolveStorefrontConfig(db, undefined, host ?? undefined);
  } catch (error) {
    if (error instanceof CommerceError && error.type === "not_found") {
      throw new StorefrontNotConfiguredError();
    }
    throw error;
  }
}

/**
 * Builds the signed read context consumed by page-data server functions. It
 * carries only public storefront scope from the bootstrap's config/auth, so
 * content loaders do not resolve the same store, key, and region again.
 */
async function buildStorefrontReadContext(
  db: CommerceDatabase,
  config: Awaited<ReturnType<typeof resolveStorefrontConfig>>,
  locale: string | null,
  secretOverride?: string
): Promise<string | null> {
  if (!config.publishableKey) return null;
  let secret: string;
  try {
    secret = secretOverride ?? themePreviewSecret(undefined);
  } catch {
    return null;
  }
  try {
    const auth = await authenticatePublishableKey(db, config.publishableKey);
    const token = await createStorefrontReadToken(secret, {
      v: 1,
      kind: "storefront-read",
      storeId: auth.storeId,
      salesChannelIds: auth.salesChannelIds,
      regionId: config.defaultRegion?.id ?? null,
      currencyCode:
        config.defaultRegion?.currencyCode ??
        config.defaultCurrencyCode ??
        "usd",
      locale,
      storeName: config.store.name,
      storeDescription: config.store.description,
      exp: Date.now() + READ_CONTEXT_TTL_MS,
    });
    return token.length <= 8000 ? token : null;
  } catch (error) {
    console.warn("[storefront] could not build read context", {
      storeId: config.store.id,
      error: storefrontErrorName(error),
    });
    return null;
  }
}

/**
 * Installed themes may omit page templates (the package schema only requires a
 * non-empty subset). Fill missing keys from the built-in baseline so a valid
 * theme cannot render a blank page for an undeclared route.
 */
function withBaselineTemplates(theme: ActiveTheme): ActiveTheme {
  if (theme.source !== "installed") return theme;
  return {
    ...theme,
    templates: {
      ...baselineActiveTheme.templates,
      ...theme.templates,
    },
  };
}

async function resolvePreviewTheme(
  db: CommerceDatabase,
  token: string,
  secret: string,
  source: "url" | "cookie" | "none",
  storeId: string
): Promise<{
  theme: ActiveTheme;
  preview: StorefrontPreview;
  previewCookie: "set" | "clear" | null;
}> {
  try {
    const claims = await verifyThemePreviewToken(secret, token);
    if (claims.storeId !== storeId) {
      throw new ThemePreviewError("TOKEN_INVALID", "preview store mismatch");
    }
    const theme = await resolveThemeInstallation(db, {
      storeId,
      installationId: claims.installationId,
      useDraft: claims.draft === true,
    });
    if (!theme || theme.releaseId !== claims.releaseId) {
      throw new ThemePreviewError("TOKEN_INVALID", "preview release mismatch");
    }
    return {
      theme,
      preview: {
        status: claims.draft ? "draft" : "published",
        installationId: claims.installationId,
      },
      previewCookie: source === "url" ? "set" : null,
    };
  } catch (error) {
    logPreviewTokenFailure(error, source, storeId);
    if (source === "url") {
      throw new StorefrontPreviewError(
        error instanceof ThemePreviewError
          ? "Preview link is invalid or expired"
          : "Preview theme could not be loaded"
      );
    }
    if (!(error instanceof ThemePreviewError)) {
      console.error("[storefront] preview theme resolution failed", {
        storeId,
        source,
        error: storefrontErrorName(error),
      });
    }
    return {
      theme: baselineActiveTheme,
      preview: { status: "expired" },
      previewCookie: "clear",
    };
  }
}

/**
 * With the theme engine off only the built-in shell renders. Validate the
 * token so the preview cookie lifecycle stays correct, but report an explicit
 * "unavailable" state instead of claiming an installed theme is being shown.
 */
async function resolveEngineOffPreview(
  db: CommerceDatabase,
  token: string,
  secret: string,
  source: "url" | "cookie" | "none",
  storeId: string
): Promise<{
  preview: StorefrontPreview;
  previewCookie: "set" | "clear" | null;
}> {
  try {
    const claims = await verifyThemePreviewToken(secret, token);
    if (claims.storeId !== storeId) {
      throw new ThemePreviewError("TOKEN_INVALID", "preview store mismatch");
    }
    const theme = await resolveThemeInstallation(db, {
      storeId,
      installationId: claims.installationId,
      useDraft: claims.draft === true,
    });
    if (!theme || theme.releaseId !== claims.releaseId) {
      throw new ThemePreviewError("TOKEN_INVALID", "preview release mismatch");
    }
    return {
      preview: { status: "unavailable" },
      previewCookie: source === "url" ? "set" : null,
    };
  } catch (error) {
    logPreviewTokenFailure(error, source, storeId);
    if (source === "url") {
      throw new StorefrontPreviewError(
        error instanceof ThemePreviewError
          ? "Preview link is invalid or expired"
          : "Preview theme could not be loaded"
      );
    }
    if (!(error instanceof ThemePreviewError)) {
      console.error("[storefront] preview theme resolution failed", {
        storeId,
        source,
        error: storefrontErrorName(error),
      });
    }
    return {
      preview: { status: "expired" },
      previewCookie: "clear",
    };
  }
}

export async function loadStorefrontBootstrap(
  input: LoadStorefrontBootstrapInput = {}
): Promise<LoadStorefrontBootstrapResult> {
  const startedAt = performance.now();
  const db = input.db ?? getDb();
  const cache = input.cache ?? themeCache(undefined);
  const engineEnabled = input.engineEnabled ?? themeEngineEnabled();
  const config = await findStorefrontConfig(db, input.host);
  const locale = resolveStorefrontLocale(config.supportedLocales, input.locale ?? null);
  const token = input.previewToken ?? null;
  const source = input.previewTokenSource ?? (token ? "url" : "none");
  const readContext = engineEnabled
    ? await buildStorefrontReadContext(
        db,
        config,
        locale,
        input.previewSecret
      )
    : null;

  if (!engineEnabled) {
    let preview: StorefrontPreview | null = null;
    let previewCookie: "set" | "clear" | null = null;
    if (token) {
      const secret = input.previewSecret ?? themePreviewSecret(undefined);
      const previewResult = await resolveEngineOffPreview(
        db,
        token,
        secret,
        source,
        config.store.id
      );
      preview = previewResult.preview;
      previewCookie = previewResult.previewCookie;
    }

    logStorefrontTiming("theme.bootstrap", startedAt, {
      storeId: config.store.id,
      themeId: baselineActiveTheme.themeId,
      engineEnabled: false,
      themeFallback: false,
      preview: preview?.status ?? "none",
    });

    return {
      bootstrap: {
        config,
        theme: baselineActiveTheme,
        engineEnabled: false,
        locale,
        preview,
        themeFallback: false,
        readContext,
      },
      previewCookie,
    };
  }

  const resolutionStartedAt = performance.now();
  let theme: ActiveTheme | null = null;
  let preview: StorefrontPreview | null = null;
  let previewCookie: "set" | "clear" | null = null;
  let themeFallback = false;

  if (token) {
    const secret = input.previewSecret ?? themePreviewSecret(undefined);
    const previewResult = await resolvePreviewTheme(
      db,
      token,
      secret,
      source,
      config.store.id
    );
    theme = withBaselineTemplates(previewResult.theme);
    preview = previewResult.preview;
    previewCookie = previewResult.previewCookie;
    if (previewResult.preview.status === "expired") {
      theme = null;
    }
  }

  if (!theme) {
    try {
      theme = await resolveActiveTheme(db, cache, { storeId: config.store.id });
    } catch (error) {
      console.error("[storefront] theme resolution failed", {
        storeId: config.store.id,
        error: storefrontErrorName(error),
      });
      themeFallback = true;
    }
    theme = theme ? withBaselineTemplates(theme) : baselineActiveTheme;
  }

  logStorefrontTiming("theme.resolve", resolutionStartedAt, {
    storeId: config.store.id,
    themeId: theme.themeId,
    source: theme.source,
    themeFallback,
    preview: preview?.status ?? "none",
  });

  logStorefrontTiming("theme.bootstrap", startedAt, {
    storeId: config.store.id,
    themeId: theme.themeId,
    engineEnabled,
    themeFallback,
    preview: preview?.status ?? "none",
  });

  return {
    bootstrap: {
      config,
      theme,
      engineEnabled,
      locale,
      preview,
      themeFallback,
      readContext,
    },
    previewCookie,
  };
}
