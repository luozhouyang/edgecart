import { describe, expect, it } from "vitest";
import {
  indexPageTitle,
  selectedProduct,
  selectedProducts,
  selectInitialIndexData,
  selectInitialProductData,
  selectInitialTaxonomyData,
  shouldLoadStorefrontPageData,
} from "@/lib/storefront/page-data-select";
import type { ThemePageData } from "@/lib/storefront/page-data";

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
  it("prefers initial products over loaded products", () => {
    const initial = [{ id: "initial" }];
    const loaded = [{ id: "loaded" }];

    expect(selectedProducts({ products: initial }, { products: loaded })).toBe(
      initial
    );
  });

  it("uses loaded products when initial data is null", () => {
    const loaded = [{ id: "loaded" }];

    expect(selectedProducts(null, { products: loaded })).toBe(loaded);
  });

  it("returns an empty list when neither source has products", () => {
    expect(selectedProducts(null, undefined)).toEqual([]);
  });

  it("prefers the initial product over a loaded product list", () => {
    const initial = { id: "initial" };
    const loaded = [{ id: "loaded" }];

    expect(selectedProduct({ product: initial }, { products: loaded })).toBe(
      initial
    );
  });

  it("uses the first loaded product when initial product is null", () => {
    const loaded = [{ id: "loaded" }];

    expect(selectedProduct(null, { products: loaded })).toBe(loaded[0]);
  });

  it("returns null when neither source has a product", () => {
    expect(selectedProduct(null, { products: [] })).toBeNull();
  });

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

describe("index page data guards", () => {
  it("loads page data only when a publishable key is configured", () => {
    expect(shouldLoadStorefrontPageData({ publishableKey: null })).toBe(false);
    expect(shouldLoadStorefrontPageData({ publishableKey: "pk_test" })).toBe(
      true
    );
  });

  it("uses the Shop title when loader data is null", () => {
    expect(indexPageTitle(null)).toBe("Shop");
    expect(indexPageTitle({ title: "Store" })).toBe("Store — Shop");
  });
});
