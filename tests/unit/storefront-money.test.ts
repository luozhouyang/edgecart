import { describe, expect, it } from "vitest";
import { formatMoney } from "@/lib/storefront/money";

describe("formatMoney", () => {
  it("uses a deterministic en-US fallback so SSR and hydration agree", () => {
    expect(formatMoney(2500, "usd")).toBe("$25.00");
    expect(formatMoney(2500, "usd")).toBe(formatMoney(2500, "usd", "en-US"));
  });

  it("still uses an explicit locale when provided", () => {
    expect(formatMoney(2500, "usd", "de-DE")).not.toBe(
      formatMoney(2500, "usd", "en-US")
    );
  });
});
