import { describe, expect, it, vi } from "vitest";
import {
  selectInitialIndexData,
  selectInitialProductData,
  selectInitialTaxonomyData,
} from "@/lib/storefront/page-data-select";
import type { ThemePageData } from "@/lib/storefront/page-data";
import { getIndexPageData } from "@/lib/storefront/page-data-functions";
import { Route } from "@/routes/_storefront/index";

vi.mock("@/lib/storefront/page-data-functions", () => ({
  getIndexPageData: vi.fn(),
}));

const indexData = {
  pageType: "index",
  title: "Store",
  products: [],
  productCount: 0,
  categories: [],
  collections: [],
  pageSize: 24,
} as ThemePageData;

describe("page data selection", () => {
  it("selects index data only for the default view", () => {
    expect(selectInitialIndexData(indexData, 0, "", 24)).toBe(indexData);
    expect(selectInitialIndexData(indexData, 1, "", 24)).toBeNull();
    expect(selectInitialIndexData(indexData, 0, "shirt", 24)).toBeNull();
    expect(selectInitialIndexData(indexData, 0, "", 12)).toBeNull();
  });

  it("selects product data only for the matching handle", () => {
    const data = {
      pageType: "product",
      title: "Shirt",
      product: { id: "prod_1", handle: "shirt", title: "Shirt" },
    } as unknown as ThemePageData;
    expect(selectInitialProductData(data, "shirt")).toBe(data);
    expect(selectInitialProductData(data, "hat")).toBeNull();
  });

  it("selects taxonomy data only for the matching kind and handle", () => {
    const data = {
      pageType: "collection",
      title: "Summer",
      description: null,
      taxonomyId: "col_1",
      products: [],
      productCount: 0,
      pageSize: 48,
      handle: "summer",
    } as unknown as ThemePageData;
    expect(selectInitialTaxonomyData(data, "collection", "summer")).toBe(data);
    expect(selectInitialTaxonomyData(data, "category", "summer")).toBeNull();
  });
});

describe("index route data guard", () => {
  it("returns null without invoking page data when no publishable key is configured", async () => {
    vi.mocked(getIndexPageData).mockClear();
    const result = await Route.options.loader!({
      context: { storefront: { config: { publishableKey: null } } },
    } as never);

    expect(result).toBeNull();
    expect(getIndexPageData).not.toHaveBeenCalled();
  });

  it("uses the Shop title when loader data is null", async () => {
    const result = await Route.options.head!({ loaderData: null } as never);

    expect(result.meta).toEqual([{ title: "Shop" }]);
  });
});
