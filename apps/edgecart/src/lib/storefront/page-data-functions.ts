import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const locale = z.string().min(1).max(35).nullable();

export const getIndexPageData = createServerFn({ method: "GET" })
  .validator(z.object({ limit: z.number().int().min(1).max(48), locale }))
  .handler(async ({ data }) => {
    const [{ loadIndexPageData }, { getDb }] = await Promise.all([
      import("@/server/storefront-page-data.server"),
      import("@/server/db"),
    ]);
    return await loadIndexPageData(getDb(), data);
  });

export const getProductPageData = createServerFn({ method: "GET" })
  .validator(z.object({ handle: z.string().min(1).max(200), locale }))
  .handler(async ({ data }) => {
    const [{ loadProductPageData }, { getDb }] = await Promise.all([
      import("@/server/storefront-page-data.server"),
      import("@/server/db"),
    ]);
    return await loadProductPageData(getDb(), data);
  });

export const getTaxonomyPageData = createServerFn({ method: "GET" })
  .validator(
    z.object({
      kind: z.enum(["collection", "category"]),
      handle: z.string().min(1).max(200),
      locale,
    })
  )
  .handler(async ({ data }) => {
    const [{ loadTaxonomyPageData }, { getDb }] = await Promise.all([
      import("@/server/storefront-page-data.server"),
      import("@/server/db"),
    ]);
    return await loadTaxonomyPageData(getDb(), data);
  });
