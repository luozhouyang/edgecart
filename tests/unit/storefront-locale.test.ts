import { describe, expect, it } from "vitest";
import { resolveStorefrontLocale } from "@/lib/storefront/locale";

describe("storefront locale", () => {
  it("keeps a supported requested locale", () => {
    expect(resolveStorefrontLocale(["en", "fr"], "fr")).toBe("fr");
  });

  it("falls back to the first supported locale", () => {
    expect(resolveStorefrontLocale(["en", "fr"], "de")).toBe("en");
    expect(resolveStorefrontLocale([], "fr")).toBeNull();
  });
});
