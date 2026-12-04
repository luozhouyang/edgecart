import { describe, expect, it, vi } from "vitest";
import { logStorefrontTiming } from "@/lib/storefront/timing";

describe("storefront timing logs", () => {
  it("logs a rounded duration and drops undefined fields", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    logStorefrontTiming("theme.resolve", performance.now() - 12.4, {
      storeId: "str_1",
      themeId: "acme.bold",
      handle: undefined,
    });
    expect(info).toHaveBeenCalledWith(
      "[storefront] theme.resolve.ms",
      expect.any(Number),
      { storeId: "str_1", themeId: "acme.bold" }
    );
    info.mockRestore();
  });
});
