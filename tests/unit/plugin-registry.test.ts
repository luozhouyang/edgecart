import { describe, expect, test } from "vitest";

import {
  generatePublisherApiKey,
  generateReleaseSigningKeyPair,
  hashPublisherApiKey,
  isPublisherApiKey,
  publisherApiKeyPrefix,
  releaseSignaturePayload,
  signReleasePayload,
  verifyReleaseSignature,
} from "../../packages/plugin-registry/src/index.ts";

describe("publisher API keys", () => {
  test("generates ec_sk_ keys with 43 base64url characters", () => {
    const first = generatePublisherApiKey();
    const second = generatePublisherApiKey();
    expect(first).toMatch(/^ec_sk_[A-Za-z0-9_-]{43}$/);
    expect(isPublisherApiKey(first)).toBe(true);
    expect(first).not.toBe(second);
  });

  test("rejects malformed keys", () => {
    expect(isPublisherApiKey("")).toBe(false);
    expect(isPublisherApiKey("ec_sk_short")).toBe(false);
    expect(isPublisherApiKey("pk_sk_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toBe(
      false
    );
  });

  test("hashes deterministically and exposes only an 8-character prefix", async () => {
    const key = generatePublisherApiKey();
    const hash = await hashPublisherApiKey(key);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).toBe(await hashPublisherApiKey(key));
    expect(hash).not.toBe(await hashPublisherApiKey(generatePublisherApiKey()));
    expect(publisherApiKeyPrefix(key)).toBe(key.slice(0, 8));
    expect(publisherApiKeyPrefix(key)).not.toBe(key);
  });
});

describe("release signatures", () => {
  test("signs and verifies the canonical payload", async () => {
    const keypair = await generateReleaseSigningKeyPair();
    const payload = releaseSignaturePayload(
      "acme.loyalty",
      "1.2.3",
      "a".repeat(64),
      "b".repeat(64)
    );
    expect(payload).toBe(
      `acme.loyalty@1.2.3\n${"a".repeat(64)}\n${"b".repeat(64)}`
    );

    const signature = await signReleasePayload(keypair.privateKey, payload);
    expect(signature).toMatch(/^[A-Za-z0-9+/]+=*$/);
    await expect(
      verifyReleaseSignature(keypair.publicKey, payload, signature)
    ).resolves.toBe(true);
  });

  test("fails closed for tampered payloads and malformed inputs", async () => {
    const keypair = await generateReleaseSigningKeyPair();
    const payload = releaseSignaturePayload(
      "acme.loyalty",
      "1.0.0",
      "c".repeat(64),
      "d".repeat(64)
    );
    const signature = await signReleasePayload(keypair.privateKey, payload);

    await expect(
      verifyReleaseSignature(
        keypair.publicKey,
        payload.replace("1.0.0", "1.0.1"),
        signature
      )
    ).resolves.toBe(false);
    await expect(
      verifyReleaseSignature("not-base64", payload, signature)
    ).resolves.toBe(false);
    await expect(
      verifyReleaseSignature(keypair.publicKey, payload, "not-base64")
    ).resolves.toBe(false);

    const otherKeypair = await generateReleaseSigningKeyPair();
    await expect(
      verifyReleaseSignature(otherKeypair.publicKey, payload, signature)
    ).resolves.toBe(false);
  });
});

test("plugin registry no longer exports local yank or reinstate", async () => {
  const registry = await import("../../packages/plugin-registry/src/index.ts");
  expect("yankPluginRelease" in registry).toBe(false);
  expect("reinstatePluginRelease" in registry).toBe(false);
  expect("assertPluginReinstateCapacity" in registry).toBe(false);
});
