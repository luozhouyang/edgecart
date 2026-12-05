import { describe, expect, it } from "vitest";
import { stripThemePreviewParam } from "../../apps/edgecart/src/lib/theme/preview-url.ts";

describe("stripThemePreviewParam", () => {
  it("removes only the preview token and keeps other search params", () => {
    expect(
      stripThemePreviewParam(
        "https://shop.test/products/hat?themePreview=tok&utm_source=mail#reviews"
      )
    ).toBe(
      "https://shop.test/products/hat?utm_source=mail#reviews"
    );
  });

  it("removes the query string when the token is the only parameter", () => {
    expect(stripThemePreviewParam("https://shop.test/?themePreview=tok")).toBe(
      "https://shop.test/"
    );
  });

  it("leaves URLs without the token unchanged", () => {
    expect(stripThemePreviewParam("https://shop.test/products/hat?x=1")).toBe(
      "https://shop.test/products/hat?x=1"
    );
  });
});
