import { describe, expect, it } from "vitest";
import {
  createStorefrontReadToken,
  verifyStorefrontReadToken,
  type StorefrontReadClaims,
} from "../../apps/edgecart/src/server/storefront-read-token.ts";

const SECRET = "storefront-read-secret";

function claims(
  overrides: Partial<StorefrontReadClaims> = {}
): StorefrontReadClaims {
  return {
    v: 1,
    kind: "storefront-read",
    storeId: "str_1",
    salesChannelIds: ["sc_1"],
    regionId: "reg_1",
    currencyCode: "usd",
    locale: "de-DE",
    storeName: "Demo",
    storeDescription: "Small-batch goods",
    exp: Date.now() + 60_000,
    ...overrides,
  };
}

describe("storefront read token", () => {
  it("round-trips a signed read context", async () => {
    const token = await createStorefrontReadToken(SECRET, claims());
    const verified = await verifyStorefrontReadToken(SECRET, token);
    expect(verified.storeId).toBe("str_1");
    expect(verified.salesChannelIds).toEqual(["sc_1"]);
    expect(verified.locale).toBe("de-DE");
  });

  it("rejects tampering, a wrong secret, and expiry", async () => {
    const token = await createStorefrontReadToken(SECRET, claims());
    await expect(
      verifyStorefrontReadToken(SECRET, `${token}x`)
    ).rejects.toThrow(/invalid/);
    await expect(
      verifyStorefrontReadToken("wrong", token)
    ).rejects.toThrow(/invalid/);

    const expired = await createStorefrontReadToken(
      SECRET,
      claims({ exp: Date.now() - 1_000 })
    );
    await expect(
      verifyStorefrontReadToken(SECRET, expired)
    ).rejects.toThrow(/expired/);
  });
});
