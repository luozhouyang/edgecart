import { describe, expect, test } from "vitest";

import {
  decryptSecret,
  encryptSecret,
  encryptSettingsSecrets,
  isEncryptedSecret,
  reencryptSecret,
} from "../../packages/plugin-runtime/src/index.ts";

describe("plugin secret cipher", () => {
  test("round-trips encrypted values and leaves legacy plaintext readable", async () => {
    const encrypted = await encryptSecret("test-key", "super-secret");
    expect(isEncryptedSecret(encrypted)).toBe(true);
    expect(encrypted).toMatch(/^enc:v2:[^:]+:/);
    expect(encrypted).not.toContain("super-secret");
    expect(await decryptSecret("test-key", encrypted)).toBe("super-secret");
    expect(await decryptSecret("test-key", "legacy-plaintext")).toBe(
      "legacy-plaintext"
    );
    await expect(decryptSecret("other-key", encrypted)).rejects.toBeDefined();
  });

  test("rotates old envelopes with a previous-key ring", async () => {
    const encrypted = await encryptSecret("old-key", "super-secret");
    expect(await decryptSecret("new-key", encrypted, ["old-key"])).toBe(
      "super-secret"
    );
    const migrated = await reencryptSecret("new-key", encrypted, ["old-key"]);
    expect(migrated).not.toBe(encrypted);
    expect(await decryptSecret("new-key", migrated)).toBe("super-secret");
    await expect(decryptSecret("new-key", migrated, ["old-key"])).resolves.toBe(
      "super-secret"
    );
  });

  test("does not double-encrypt and only encrypts secret schema fields", async () => {
    const once = await encryptSecret("test-key", "value");
    expect(await encryptSecret("test-key", once)).toBe(once);

    const settings = await encryptSettingsSecrets(
      [
        { name: "api_key", label: "API key", type: "secret" },
        { name: "mode", label: "Mode", type: "string" },
      ],
      { api_key: "value", mode: "live" },
      "test-key"
    );
    expect(settings.api_key).toMatch(/^enc:v2:/);
    expect(settings.mode).toBe("live");

    const legacy = await encryptSettingsSecrets(
      [],
      { api_key: "value", mode: "live" },
      "test-key"
    );
    expect(legacy.api_key).toMatch(/^enc:v2:/);
    expect(legacy.mode).toBe("live");
  });

  test("returns settings unchanged without a configured key", async () => {
    const settings = await encryptSettingsSecrets(
      [{ name: "api_key", label: "API key", type: "secret" }],
      { api_key: "value" },
      undefined
    );
    expect(settings).toEqual({ api_key: "value" });
  });
});
