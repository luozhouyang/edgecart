import { describe, expect, it } from "vitest";
import { storefrontPageType } from "../../apps/edgecart/src/lib/storefront/page-type.ts";

describe("storefrontPageType", () => {
  it("maps storefront paths to theme page types", () => {
    expect(storefrontPageType("/")).toBe("index");
    expect(storefrontPageType("/products/hat")).toBe("product");
    expect(storefrontPageType("/collections/summer")).toBe("collection");
    expect(storefrontPageType("/categories/tops")).toBe("category");
    expect(storefrontPageType("/cart")).toBe("cart");
    expect(storefrontPageType("/checkout")).toBe("cart");
    expect(storefrontPageType("/account")).toBe("account");
    expect(storefrontPageType("/order/ord_1")).toBe("order");
  });

  it("falls back to index for unknown storefront paths", () => {
    expect(storefrontPageType("/something-else")).toBe("index");
  });
});
