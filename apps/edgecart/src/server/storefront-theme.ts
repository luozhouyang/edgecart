import { StorefrontPreviewError } from "@/lib/storefront/bootstrap-types";
import { THEME_PREVIEW_COOKIE } from "@/lib/theme/preview-cookie";
import { themeBucket } from "@/server/bindings";
import { getDb } from "@/server/db";
import { loadStorefrontBootstrap } from "@/server/storefront-bootstrap.server";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
  CommerceError,
  findStoreByHost,
} from "@edgecart/commerce";
import { serveThemeAsset } from "@edgecart/theme-runtime";
import { Hono } from "hono";
import { deleteCookie, getCookie } from "hono/cookie";

const router = new Hono<HonoRuntimeContext>();

router.get("/storefront/theme-preview/exit", (c) => {
  deleteCookie(c, THEME_PREVIEW_COOKIE, { path: "/" });
  return c.redirect("/");
});

/**
 * Public theme payload for the storefront. Resolution is shared with SSR:
 * a preview token (query or cookie) resolves its installation, including draft
 * claims; otherwise the active theme is used, with the built-in baseline as the
 * fallback. The response is the renderer's ActiveTheme shape and contains no
 * secrets.
 */
router.get("/storefront/theme", async (c) => {
  const queryToken = c.req.query("themePreview")?.trim() || undefined;
  const cookieToken = getCookie(c, THEME_PREVIEW_COOKIE)?.trim() || undefined;
  const previewToken = queryToken ?? cookieToken;
  try {
    const { bootstrap, previewCookie } = await loadStorefrontBootstrap({
      previewToken: previewToken ?? undefined,
      previewTokenSource: queryToken
        ? "url"
        : cookieToken
          ? "cookie"
          : "none",
      host: c.req.header("host") ?? null,
    });
    if (previewCookie === "clear") {
      deleteCookie(c, THEME_PREVIEW_COOKIE, { path: "/" });
    }
    c.header("Cache-Control", "no-store");
    return c.json(bootstrap.theme);
  } catch (error) {
    if (error instanceof StorefrontPreviewError) {
      throw new CommerceError("not_found", "Preview not found");
    }
    throw error;
  }
});

/** Versioned assets are immutable, so they can be cached for a year. */
router.get("/storefront/themes/:releaseId/assets/:*{.*}", async (c) => {
  const db = getDb();
  const store = await findStoreByHost(db, c.req.header("host"));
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
