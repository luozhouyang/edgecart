import {
  CommerceError,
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
import { StorefrontPreviewError } from "@/lib/storefront/bootstrap-types";
import { resolveStorefrontLocale } from "@/lib/storefront/locale";
import { logStorefrontTiming } from "@/lib/storefront/timing";
import { getDb } from "@/server/db";
import { themeCache, themePreviewSecret } from "@/server/bindings";
import { themeEngineEnabled } from "@/server/theme-flags";

export { StorefrontPreviewError };

export interface LoadStorefrontBootstrapInput {
  db?: CommerceDatabase;
  cache?: ThemeCache;
  previewToken?: string | null;
  previewTokenSource?: "url" | "cookie" | "none";
  locale?: string | null;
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

async function findStorefrontConfig(db: CommerceDatabase) {
  try {
    return await resolveStorefrontConfig(db);
  } catch (error) {
    if (error instanceof CommerceError && error.type === "not_found") {
      throw new CommerceError(
        "not_found",
        "No active store is available for this deployment",
        "store_not_configured"
      );
    }
    throw error;
  }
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
    if (source !== "url" && error instanceof ThemePreviewError) {
      return {
        theme: baselineActiveTheme,
        preview: { status: "expired" },
        previewCookie: "clear",
      };
    }
    if (source === "url" && error instanceof ThemePreviewError) {
      throw new StorefrontPreviewError();
    }
    throw error;
  }
}

export async function loadStorefrontBootstrap(
  input: LoadStorefrontBootstrapInput = {}
): Promise<LoadStorefrontBootstrapResult> {
  const startedAt = performance.now();
  const db = input.db ?? getDb();
  const cache = input.cache ?? themeCache(undefined);
  const engineEnabled = input.engineEnabled ?? themeEngineEnabled();
  const config = await findStorefrontConfig(db);
  const locale = resolveStorefrontLocale(config.supportedLocales, input.locale ?? null);
  const token = input.previewToken ?? null;
  const source = input.previewTokenSource ?? (token ? "url" : "none");

  if (!engineEnabled) {
    let preview: StorefrontPreview | null = null;
    if (token) {
      const secret = input.previewSecret ?? themePreviewSecret(undefined);
      const previewResult = await resolvePreviewTheme(
        db,
        token,
        secret,
        source,
        config.store.id
      );
      preview = previewResult.preview;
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
      },
      previewCookie: token ? "clear" : null,
    };
  }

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
    theme = previewResult.theme;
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
    theme ??= baselineActiveTheme;
  }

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
    },
    previewCookie,
  };
}
