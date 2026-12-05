import type {
  ThemeIndexPageData,
  ThemePageData,
  ThemeProductPageData,
  ThemeTaxonomyPageData,
} from "./page-data";

export interface HomeMetaTag {
  title?: string;
  name?: string;
  property?: string;
  content?: string;
}

export function selectedProducts<T>(
  initial: { products: T[] } | null | undefined,
  loaded: { products: T[] } | null | undefined
): T[] {
  return initial?.products ?? loaded?.products ?? [];
}

export function selectedProduct<T>(
  initial: { product: T } | null | undefined,
  loaded: { products: T[] } | null | undefined
): T | null {
  return initial?.product ?? loaded?.products[0] ?? null;
}

export function shouldLoadStorefrontPageData(config: {
  publishableKey: string | null;
}): boolean {
  return config.publishableKey !== null;
}

export function indexPageTitle(
  data: { title: string } | null | undefined
): string {
  return data ? `${data.title} — Shop` : "Storefront not configured — Shop";
}

export function indexHeadMeta(
  data: ThemeIndexPageData | null | undefined
): HomeMetaTag[] {
  const title = indexPageTitle(data);
  const meta: HomeMetaTag[] = [{ title }];
  if (data?.description) {
    meta.push(
      { name: "description", content: data.description },
      { property: "og:title", content: title },
      { property: "og:description", content: data.description }
    );
  }
  return meta;
}

export function productPageTitle(
  data: ThemeProductPageData | null | undefined
): string {
  if (data) return `${data.product.title} — Shop`;
  return data === null
    ? "Storefront not configured — Shop"
    : "Product not found — Shop";
}

export function taxonomyPageTitle(
  data: ThemeTaxonomyPageData | null | undefined,
  notFoundTitle: string
): string {
  if (data) return `${data.title} — Shop`;
  return data === null ? "Storefront not configured — Shop" : notFoundTitle;
}

export function selectedTaxonomyLists<
  Category,
  Collection,
>(
  initial:
    | { categories: Category[]; collections: Collection[] }
    | null
    | undefined,
  loadedCategories: { categories: Category[] } | null | undefined,
  loadedCollections: { collections: Collection[] } | null | undefined
): { categories: Category[]; collections: Collection[] } {
  return {
    categories: initial ? initial.categories : (loadedCategories?.categories ?? []),
    collections: initial
      ? initial.collections
      : (loadedCollections?.collections ?? []),
  };
}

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

export function selectInitialTaxonomyPage(
  data: ThemePageData | null,
  page: number,
  kind: "collection" | "category",
  handle: string
): ThemeTaxonomyPageData | null {
  if (page !== 0) return null;
  return selectInitialTaxonomyData(data, kind, handle);
}

export function selectInitialTaxonomyData(
  data: ThemePageData | null,
  kind: "collection" | "category",
  handle: string
): ThemeTaxonomyPageData | null {
  if (!data || data.pageType !== kind) return null;
  return data.handle === handle ? data : null;
}
