import type {
  ThemeIndexPageData,
  ThemePageData,
  ThemeProductPageData,
  ThemeTaxonomyPageData,
} from "./page-data";

export function selectInitialIndexData(
  data: ThemePageData | null,
  page: number,
  search: string,
  pageSize: number
): ThemeIndexPageData | null {
  if (!data || data.pageType !== "index") return null;
  if (page !== 0 || search.trim() !== "" || data.pageSize !== pageSize) {
    return null;
  }
  return data;
}

export function selectInitialProductData(
  data: ThemePageData | null,
  handle: string
): ThemeProductPageData | null {
  if (!data || data.pageType !== "product") return null;
  return data.product.handle === handle ? data : null;
}

export function selectInitialTaxonomyData(
  data: ThemePageData | null,
  kind: "collection" | "category",
  handle: string
): ThemeTaxonomyPageData | null {
  if (!data || data.pageType !== kind) return null;
  return data.handle === handle ? data : null;
}
