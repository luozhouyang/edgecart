import { describe, expect, it } from "vitest";

import {
  createThemePreviewToken,
  verifyThemePreviewToken,
} from "../../packages/theme-runtime/src/index.ts";
import type { ThemePreviewClaims } from "../../packages/theme-runtime/src/index.ts";
import { themePreviewSecret } from "../../apps/edgecart/src/server/bindings.ts";

const SECRET = "preview-secret";

function claims(overrides: Partial<ThemePreviewClaims> = {}): ThemePreviewClaims {
  return {
    v: 1,
    storeId: "str_1",
    installationId: "thinst_1",
    releaseId: "threl_1",
    exp: Date.now() + 60_000,
    ...overrides,
  };
}

describe("theme preview tokens", () => {
  it("signs and verifies a preview token", async () => {
    const token = await createThemePreviewToken(SECRET, claims());
    const verified = await verifyThemePreviewToken(SECRET, token);
    expect(verified.storeId).toBe("str_1");
    expect(verified.installationId).toBe("thinst_1");
    expect(verified.releaseId).toBe("threl_1");
  });

  it("rejects a token signed with another secret", async () => {
    const token = await createThemePreviewToken(SECRET, claims());
    await expect(
      verifyThemePreviewToken("wrong-secret", token)
    ).rejects.toThrow(/invalid/);
  });

  it("rejects tampering", async () => {
    const token = await createThemePreviewToken(SECRET, claims());
    const [payload, signature] = token.split(".");
    const tamperedPayload =
      payload.slice(0, -1) + (payload.endsWith("A") ? "B" : "A");
    await expect(
      verifyThemePreviewToken(
        SECRET,
        `${tamperedPayload}.${signature}`
      )
    ).rejects.toThrow(/invalid/);
  });

  it("rejects expired tokens", async () => {
    const token = await createThemePreviewToken(
      SECRET,
      claims({ exp: Date.now() - 1_000 })
    );
    await expect(
      verifyThemePreviewToken(SECRET, token)
    ).rejects.toThrow(/expired/);
  });

  it("rejects an unknown token version", async () => {
    const token = await createThemePreviewToken(
      SECRET,
      claims({ v: 2 } as unknown as Partial<ThemePreviewClaims>)
    );
    await expect(
      verifyThemePreviewToken(SECRET, token)
    ).rejects.toThrow(/invalid/);
  });

  it("rejects malformed tokens", async () => {
    await expect(
      verifyThemePreviewToken(SECRET, "not-a-token")
    ).rejects.toThrow(/invalid/);
  });

  it("carries the optional draft flag", async () => {
    const token = await createThemePreviewToken(
      SECRET,
      claims({ draft: true })
    );
    expect((await verifyThemePreviewToken(SECRET, token)).draft).toBe(true);
  });

  it("rejects a non-boolean draft flag", async () => {
    const token = await createThemePreviewToken(
      SECRET,
      claims({ draft: "yes" } as unknown as Partial<ThemePreviewClaims>)
    );
    await expect(verifyThemePreviewToken(SECRET, token)).rejects.toThrow(
      /invalid/
    );
  });
});

describe("theme preview secret resolution", () => {
  it("uses a configured secret", () => {
    expect(
      themePreviewSecret({
        THEME_PREVIEW_SECRET: "configured-secret",
      } as Env)
    ).toBe("configured-secret");
  });

  it("fails closed without a secret unless dev is explicitly allowed", () => {
    expect(() =>
      themePreviewSecret({} as Env, { allowDev: false })
    ).toThrow(/THEME_PREVIEW_SECRET is required/);
    expect(
      themePreviewSecret({} as Env, { allowDev: true })
    ).toContain("theme-preview");
  });

  it("allows the development fallback outside production", () => {
    const previous = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "development";
      expect(themePreviewSecret({} as Env)).toContain("theme-preview");
      process.env.NODE_ENV = "production";
      expect(() => themePreviewSecret({} as Env)).toThrow(
        /THEME_PREVIEW_SECRET is required/
      );
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});
