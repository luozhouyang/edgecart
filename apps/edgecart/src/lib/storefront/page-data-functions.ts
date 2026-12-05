import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const locale = z.string().min(1).max(35).nullable();
const readContext = z.string().min(1).max(8192).optional();

/**
 * Page data is per-request storefront content and may reflect a preview
 * cookie. It must never be cached by a browser, CDN, or server-function URL.
 */
async function applyNoStore(): Promise<void> {
  const { setResponseHeader } = await import("@tanstack/react-start/server");
  setResponseHeader("Cache-Control", "no-store");
}

/**
 * The signed read context normally carries the store, but a missing or
 * invalid token must still resolve the storefront host rather than the
 * deployment's oldest store.
 */
async function currentRequestHost(): Promise<string | null> {
  try {
    const { getRequestHost } = await import("@tanstack/react-start/server");
    return getRequestHost() ?? null;
  } catch {
    return null;
  }
}

export const getIndexPageData = createServerFn({ method: "GET" })
  .validator(
    z.object({
      limit: z.number().int().min(1).max(48),
      locale,
      readContext,
    })
  )
  .handler(async ({ data }) => {
    await applyNoStore();
    const [{ loadIndexPageData }, { getDb }] = await Promise.all([
      import("@/server/storefront-page-data.server"),
      import("@/server/db"),
    ]);
    return await loadIndexPageData(getDb(), {
      ...data,
      host: await currentRequestHost(),
    });
  });

export const getProductPageData = createServerFn({ method: "GET" })
  .validator(
    z.object({
      handle: z.string().min(1).max(200),
      locale,
      readContext,
    })
  )
  .handler(async ({ data }) => {
    await applyNoStore();
    const [{ loadProductPageData }, { getDb }] = await Promise.all([
      import("@/server/storefront-page-data.server"),
      import("@/server/db"),
    ]);
    return await loadProductPageData(getDb(), {
      ...data,
      host: await currentRequestHost(),
    });
  });

export const getTaxonomyPageData = createServerFn({ method: "GET" })
  .validator(
    z.object({
      kind: z.enum(["collection", "category"]),
      handle: z.string().min(1).max(200),
      locale,
      readContext,
    })
  )
  .handler(async ({ data }) => {
    await applyNoStore();
    const [{ loadTaxonomyPageData }, { getDb }] = await Promise.all([
      import("@/server/storefront-page-data.server"),
      import("@/server/db"),
    ]);
    return await loadTaxonomyPageData(getDb(), {
      ...data,
      host: await currentRequestHost(),
    });
  });
