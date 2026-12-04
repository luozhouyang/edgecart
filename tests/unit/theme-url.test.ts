import { describe, expect, it } from "vitest";
import {
  resolveThemeImageUrl,
  sanitizeThemeUrl,
} from "@/lib/theme/url";
import { storefrontThemeUrl } from "@/lib/theme/theme-request";

const assetUrl = (path: string) => `/api/theme/assets/${path}`;

describe("sanitizeThemeUrl", () => {
  it("allows safe navigation targets", () => {
    expect(sanitizeThemeUrl("/products")).toBe("/products");
    expect(sanitizeThemeUrl("/collections/sale?sort=price")).toBe(
      "/collections/sale?sort=price"
    );
    expect(sanitizeThemeUrl("#reviews")).toBe("#reviews");
    expect(sanitizeThemeUrl("mailto:hello@example.com")).toBe(
      "mailto:hello@example.com"
    );
    expect(sanitizeThemeUrl("https://example.com/shop")).toBe(
      "https://example.com/shop"
    );
    expect(sanitizeThemeUrl("  /trimmed  ")).toBe("/trimmed");
  });

  it("rejects unsafe and unsupported targets", () => {
    for (const value of [
      "//evil.example",
      "/\\evil.example",
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "http://example.com",
      "products",
      "",
      "   ",
      "/safe\njavascript:alert(1)",
      null,
      undefined,
      42,
    ]) {
      expect(sanitizeThemeUrl(value)).toBeNull();
    }
  });
});

describe("resolveThemeImageUrl", () => {
  it("resolves relative theme assets through assetUrl", () => {
    expect(resolveThemeImageUrl("assets/hero.png", assetUrl)).toBe(
      "/api/theme/assets/assets/hero.png"
    );
    expect(resolveThemeImageUrl("./assets/hero.png", assetUrl)).toBe(
      "/api/theme/assets/assets/hero.png"
    );
  });

  it("allows https and root-relative images unchanged", () => {
    expect(
      resolveThemeImageUrl("https://cdn.example.com/hero.png", assetUrl)
    ).toBe("https://cdn.example.com/hero.png");
    expect(resolveThemeImageUrl("/uploads/hero.png", assetUrl)).toBe(
      "/uploads/hero.png"
    );
  });

  it("rejects unsafe image values and traversal", () => {
    expect(resolveThemeImageUrl("javascript:alert(1)", assetUrl)).toBeNull();
    expect(resolveThemeImageUrl("data:image/png;base64,AAAA", assetUrl)).toBeNull();
    expect(resolveThemeImageUrl("../secret.png", assetUrl)).toBeNull();
    expect(resolveThemeImageUrl("assets/../../secret.png", assetUrl)).toBeNull();
    expect(resolveThemeImageUrl("//evil.example/hero.png", assetUrl)).toBeNull();
    expect(resolveThemeImageUrl("", assetUrl)).toBeNull();
  });
});

describe("storefrontThemeUrl", () => {
  it("uses the plain endpoint without a preview parameter", () => {
    expect(storefrontThemeUrl("")).toBe("/api/storefront/theme");
    expect(storefrontThemeUrl("?foo=bar")).toBe("/api/storefront/theme");
    expect(storefrontThemeUrl(null)).toBe("/api/storefront/theme");
  });

  it("forwards themePreview to the theme endpoint", () => {
    expect(storefrontThemeUrl("?themePreview=abc123")).toBe(
      "/api/storefront/theme?themePreview=abc123"
    );
    expect(storefrontThemeUrl("?themePreview=a%2Bb%3D")).toBe(
      "/api/storefront/theme?themePreview=a%2Bb%3D"
    );
  });
});
