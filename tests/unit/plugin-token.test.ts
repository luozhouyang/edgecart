import { describe, expect, test } from "vitest";

import {
  PluginTokenError,
  signInvocationToken,
  tokenTtlMs,
  verifyInvocationToken,
  type InvocationClaims,
} from "../../packages/plugin-runtime/src/token.ts";

const SECRET = "test-secret";

function claims(overrides: Partial<InvocationClaims> = {}): InvocationClaims {
  return {
    v: 1,
    installId: "plinst_test",
    storeId: "str_test",
    pluginId: "acme.test",
    capabilities: ["storage"],
    requestId: "req_test",
    exp: Date.now() + 30_000,
    ...overrides,
  };
}

describe("plugin invocation tokens", () => {
  test("round-trips claims including the subject", async () => {
    const token = await signInvocationToken(
      SECRET,
      claims({ subject: { cartId: "cart_1", customerId: "cus_1" } })
    );
    const verified = await verifyInvocationToken(SECRET, token);
    expect(verified.storeId).toBe("str_test");
    expect(verified.capabilities).toEqual(["storage"]);
    expect(verified.subject).toEqual({
      cartId: "cart_1",
      customerId: "cus_1",
    });
  });

  test("rejects a tampered payload and a wrong secret", async () => {
    const token = await signInvocationToken(SECRET, claims());
    const [payload, signature] = token.split(".");
    const tampered = `${payload}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
    await expect(
      verifyInvocationToken(SECRET, tampered)
    ).rejects.toBeInstanceOf(PluginTokenError);
    await expect(
      verifyInvocationToken("other-secret", token)
    ).rejects.toMatchObject({ code: "TOKEN_INVALID" });
  });

  test("rejects malformed and expired tokens", async () => {
    await expect(
      verifyInvocationToken(SECRET, "not-a-token")
    ).rejects.toMatchObject({ code: "TOKEN_INVALID" });

    const expired = await signInvocationToken(
      SECRET,
      claims({ exp: Date.now() - 1 })
    );
    await expect(
      verifyInvocationToken(SECRET, expired)
    ).rejects.toMatchObject({ code: "TOKEN_EXPIRED" });
  });

  test("token lifetimes are ordered sync < action < long", () => {
    expect(tokenTtlMs("sync")).toBeLessThan(tokenTtlMs("action"));
    expect(tokenTtlMs("action")).toBeLessThan(tokenTtlMs("long"));
  });
});
