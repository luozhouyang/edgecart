import { describe, expect, it } from "vitest";
import { storefrontResponseHeaders } from "../../apps/edgecart/src/lib/storefront/headers.ts";

describe("storefrontResponseHeaders", () => {
  it("always disables caching and referrers", () => {
    expect(storefrontResponseHeaders(false)).toEqual({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
  });

  it("keeps preview URLs out of search indexes", () => {
    expect(storefrontResponseHeaders(true)).toEqual({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    });
  });
});
