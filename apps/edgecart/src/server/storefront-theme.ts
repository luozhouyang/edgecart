import { baselineTheme } from "@/lib/theme/baseline-manifest";
import {
  baselineSettings,
  baselineTemplates,
} from "@/lib/theme/baseline-templates";
import { THEME_PREVIEW_COOKIE } from "@/lib/theme/preview-cookie";
import {
  themeBucket,
  themeCache,
  themePreviewSecret,
} from "@/server/bindings";
import { getDb } from "@/server/db";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
  CommerceError,
  findDeploymentStore,
} from "@edgecart/commerce";
import {
  ThemePreviewError,
  resolveActiveTheme,
  resolveThemeInstallation,
  serveThemeAsset,
  verifyThemePreviewToken,
  type ActiveTheme,
} from "@edgecart/theme-runtime";
import { Hono } from "hono";
import { deleteCookie } from "hono/cookie";

const router = new Hono<HonoRuntimeContext>();

router.get("/storefront/theme-preview/exit", (c) => {
  deleteCookie(c, THEME_PREVIEW_COOKIE, { path: "/" });
  return c.redirect("/");
});

/** The payload the storefront renderer expects when no theme is active. */
export function builtinActiveTheme(): ActiveTheme {
  return {
    source: "builtin",
    installationId: null,
    releaseId: null,
    themeId: baselineTheme.id,
    version: baselineTheme.version,
    manifest: baselineTheme,
    settings: baselineSettings,
    templates: baselineTemplates,
    assetBaseUrl: "",
  };
}

/**
 * Public theme payload for the storefront. A preview token resolves a specific
 * installation for its owning store; otherwise the active theme is used, with
 * the built-in baseline as the fallback. The response is the renderer's
 * ActiveTheme shape and contains no secrets.
 */
router.get("/storefront/theme", async (c) => {
  const db = getDb();
  const store = await findDeploymentStore(db, { activeOnly: true });
  if (!store) {
    throw new CommerceError("not_found", "Store not found");
  }

  const preview = c.req.query("themePreview");
  if (preview) {
    try {
      const claims = await verifyThemePreviewToken(
        themePreviewSecret(c.env),
        preview
      );
      if (claims.storeId !== store.id) {
        throw new CommerceError("not_found", "Preview not found");
      }
      const theme = await resolveThemeInstallation(db, {
        storeId: store.id,
        installationId: claims.installationId,
      });
      if (!theme || theme.releaseId !== claims.releaseId) {
        throw new CommerceError("not_found", "Preview not found");
      }
      c.header("Cache-Control", "no-store");
      return c.json(theme);
    } catch (error) {
      if (error instanceof ThemePreviewError) {
        throw new CommerceError("not_found", "Preview not found");
      }
      throw error;
    }
  }

  const theme = await resolveActiveTheme(db, themeCache(c.env), {
    storeId: store.id,
  });
  c.header("Cache-Control", "no-store");
  return c.json(theme ?? builtinActiveTheme());
});

/** Versioned assets are immutable, so they can be cached for a year. */
router.get("/storefront/themes/:releaseId/assets/:*{.*}", async (c) => {
  const db = getDb();
  const store = await findDeploymentStore(db, { activeOnly: true });
  if (!store) {
    throw new CommerceError("not_found", "Store not found");
  }
  const bucket = themeBucket(c.env);
  if (!bucket) {
    throw new CommerceError(
      "not_allowed",
      "Theme storage is not configured",
      "themes_unavailable"
    );
  }

  const assetPath = c.req.param("*") ?? "";
  const asset = await serveThemeAsset(db, bucket, {
    storeId: store.id,
    releaseId: c.req.param("releaseId"),
    path: assetPath,
  });
  if (!asset) {
    throw new CommerceError("not_found", "Asset not found");
  }

  const body = new ArrayBuffer(asset.bytes.byteLength);
  new Uint8Array(body).set(asset.bytes);

  return new Response(body, {
    headers: {
      "Content-Type": asset.contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
      ETag: asset.etag,
      "X-Content-Type-Options": "nosniff",
    },
  });
});

export { router };
