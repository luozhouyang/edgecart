import { describe, expect, test } from "vitest";

import {
  compareSemver,
  computePluginManifestHash,
  computePluginTrustHash,
  generateReleaseSigningKeyPair,
  isEdgecartCompatible,
  isValidSemverRange,
  parsePluginManifest,
  publisherKeyFingerprint,
  releaseSignaturePayload,
  satisfiesSemverRange,
  sha256Hex,
  signMarketplaceReleaseAttestation,
  signMarketplaceRevocationBatch,
  signReleasePayload,
  verifyMarketplaceReleaseAttestation,
  verifyMarketplaceRevocationBatch,
  verifyReleaseSignature,
  type MarketplaceReleaseAttestation,
  type MarketplaceRevocationBatch,
  parseMarketplaceReleaseAttestation,
  parseMarketplaceAttestationEnvelope,
  parseMarketplaceRevocationBatch,
  verifyMarketplaceAttestationEnvelope,
} from "../../packages/marketplace-contract/src/index.ts";
import type { PluginManifestInput } from "../../packages/plugin-sdk/src/index.ts";

const MANIFEST_INPUT: PluginManifestInput = {
  schemaVersion: 1,
  id: "acme.loyalty",
  name: "Acme Loyalty",
  version: "1.2.0",
  description: "Loyalty points",
  license: "MIT",
  publisher: { id: "mppub_1", name: "Acme" },
  engines: { edgecart: ">=0.1.0 <1.0.0" },
  runtime: "sandboxed",
  capabilities: ["discounts:propose"],
  hooks: ["cart:calculate"],
  limits: { cpuMs: 20, wallMs: 1000 },
};

async function fixture() {
  const publisherKeys = await generateReleaseSigningKeyPair();
  const marketplaceKeys = await generateReleaseSigningKeyPair();
  const manifest = parsePluginManifest(MANIFEST_INPUT);
  const trustHash = await computePluginTrustHash(manifest);
  const manifestHash = await computePluginManifestHash(manifest);
  const bundle = new TextEncoder().encode(
    "export default { fetch() { return new Response('ok') } }"
  );
  const bundleHash = await sha256Hex(bundle.buffer as ArrayBuffer);
  const keyFingerprint = await publisherKeyFingerprint(
    publisherKeys.publicKey
  );
  const attestation: MarketplaceReleaseAttestation = {
    v: 1,
    kind: "edgecart.marketplace.release",
    marketplace: "https://marketplace.edgecart.dev",
    key_id: "mp_2026_12",
    listing_id: "mplst_1",
    plugin_id: "acme.loyalty",
    version: "1.2.0",
    channel: "stable",
    manifest_hash: manifestHash,
    trust_hash: trustHash,
    bundle_hash: bundleHash,
    bundle_size: bundle.byteLength,
    publisher: {
      id: "mppub_1",
      namespace: "acme",
      key_id: "pk_1",
      key_fingerprint: keyFingerprint,
    },
    scan: {
      verdict: "pass",
      ruleset: "2026-12-01.1",
      report_hash: "a".repeat(64),
    },
    review: "auto_approved",
    published_at: "2026-12-03T10:00:00.000Z",
    pricing: { model: "free" },
  };
  const attestationSignature = await signMarketplaceReleaseAttestation(
    marketplaceKeys.privateKey,
    attestation
  );
  const publisherSignature = await signReleasePayload(
    publisherKeys.privateKey,
    releaseSignaturePayload(
      "acme.loyalty",
      "1.2.0",
      trustHash,
      bundleHash
    )
  );
  return {
    manifest,
    manifestHash,
    trustHash,
    bundle,
    bundleHash,
    publisherKeys,
    marketplaceKeys,
    attestation,
    attestationSignature,
    publisherSignature,
  };
}

describe("marketplace SemVer compatibility", () => {
  test("supports the ranges publishers use for engines.edgecart", () => {
    expect(satisfiesSemverRange("1.2.3", "^1.2.0")).toBe(true);
    expect(satisfiesSemverRange("1.9.0", "^1.2.0")).toBe(true);
    expect(satisfiesSemverRange("2.0.0", "^1.2.0")).toBe(false);
    expect(satisfiesSemverRange("0.2.5", "^0.2.3")).toBe(true);
    expect(satisfiesSemverRange("0.3.0", "^0.2.3")).toBe(false);
    expect(satisfiesSemverRange("1.2.9", "~1.2.3")).toBe(true);
    expect(satisfiesSemverRange("1.3.0", "~1.2.3")).toBe(false);
    expect(satisfiesSemverRange("1.5.0", ">=1.2.3 <2.0.0")).toBe(true);
    expect(satisfiesSemverRange("1.2.2", ">=1.2.3 <2.0.0")).toBe(false);
    expect(satisfiesSemverRange("1.4.0", "1.x")).toBe(true);
    expect(satisfiesSemverRange("2.0.0", "1.x")).toBe(false);
    expect(satisfiesSemverRange("2.3.4", "1.2.3 - 2.3.4")).toBe(true);
    expect(satisfiesSemverRange("2.3.5", "1.2.3 - 2.3.4")).toBe(false);
    expect(satisfiesSemverRange("3.0.0", "^1.0.0 || ^3.0.0")).toBe(true);
    expect(satisfiesSemverRange("1.0.0", "*")).toBe(true);
    expect(satisfiesSemverRange("1.0.0-beta.1", "*")).toBe(false);
  });

  test("rejects malformed ranges and matches the manifest helper", () => {
    expect(isValidSemverRange("^1.2.3")).toBe(true);
    expect(isValidSemverRange("not-a-range")).toBe(false);
    expect(isValidSemverRange("")).toBe(false);
    const manifest = { engines: { edgecart: "^0.1.0" } };
    expect(isEdgecartCompatible(manifest, "0.1.5")).toBe(true);
    expect(isEdgecartCompatible(manifest, "1.0.0")).toBe(false);
    expect(isEdgecartCompatible({ engines: {} }, "1.0.0")).toBe(true);
  });

  test("rejects pathologically deep manifests", () => {
    let nested: Record<string, unknown> = { leaf: true };
    for (let index = 0; index < 40; index += 1) {
      nested = { nested };
    }
    expect(() =>
      parsePluginManifest({
        ...MANIFEST_INPUT,
        admin: nested,
      } as PluginManifestInput)
    ).toThrow(/nested more than/);
  });

  test("validates engines.edgecart in the manifest parser", () => {
    expect(() =>
      parsePluginManifest({ ...MANIFEST_INPUT, engines: { edgecart: "latest" } })
    ).toThrow();
    expect(() =>
      parsePluginManifest({
        ...MANIFEST_INPUT,
        engines: { edgecart: ">=0.1.0 <1.0.0" },
      })
    ).not.toThrow();
  });
});

describe("contract helpers", () => {
  test("sha256Hex accepts strings and bytes", async () => {
    const expected =
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    expect(await sha256Hex("abc")).toBe(expected);
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(expected);
  });

  test("compareSemver accepts strings and parsed versions", () => {
    expect(compareSemver("1.2.3", "1.3.0")).toBeLessThan(0);
    expect(compareSemver("2.0.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0", "1.0.0")).toBe(0);
  });
});

describe("manifest hashes", () => {
  test("manifest hash covers fields the trust hash does not", async () => {
    const base = parsePluginManifest(MANIFEST_INPUT);
    const renamed = parsePluginManifest({
      ...MANIFEST_INPUT,
      description: "Different description",
    });
    expect(await computePluginTrustHash(base)).toBe(
      await computePluginTrustHash(renamed)
    );
    expect(await computePluginManifestHash(base)).not.toBe(
      await computePluginManifestHash(renamed)
    );
  });
});

describe("marketplace attestation", () => {
  test("verifies a well-formed attestation and rejects tampering", async () => {
    const data = await fixture();
    expect(
      await verifyMarketplaceReleaseAttestation(
        data.marketplaceKeys.publicKey,
        data.attestation,
        data.attestationSignature
      )
    ).toBe(true);

    const tampered: MarketplaceReleaseAttestation = {
      ...data.attestation,
      version: "1.2.1",
    };
    expect(
      await verifyMarketplaceReleaseAttestation(
        data.marketplaceKeys.publicKey,
        tampered,
        data.attestationSignature
      )
    ).toBe(false);
  });

  test("accepts and verifies a warn scan verdict", async () => {
    const data = await fixture();
    const warn: MarketplaceReleaseAttestation = {
      ...data.attestation,
      scan: { ...data.attestation.scan, verdict: "warn" },
    };
    const signature = await signMarketplaceReleaseAttestation(
      data.marketplaceKeys.privateKey,
      warn
    );
    expect(
      await verifyMarketplaceReleaseAttestation(
        data.marketplaceKeys.publicKey,
        warn,
        signature
      )
    ).toBe(true);
    expect(parseMarketplaceReleaseAttestation(warn).scan.verdict).toBe("warn");
  });

  test("parses strictly and binds plugin id to the publisher namespace", async () => {
    const data = await fixture();
    expect(() =>
      parseMarketplaceReleaseAttestation({
        ...data.attestation,
        unexpected: true,
      })
    ).toThrow();

    const mismatched = {
      ...data.attestation,
      publisher: { ...data.attestation.publisher, namespace: "other" },
    };
    expect(() => parseMarketplaceReleaseAttestation(mismatched)).toThrow();
  });

  test("envelope parsing requires kid to match the payload", async () => {
    const data = await fixture();
    const envelope = {
      kid: "mp_2026_12",
      payload: data.attestation,
      signature: data.attestationSignature,
    };
    expect(parseMarketplaceAttestationEnvelope(envelope).kid).toBe(
      "mp_2026_12"
    );
    expect(
      await verifyMarketplaceAttestationEnvelope(
        data.marketplaceKeys.publicKey,
        envelope
      )
    ).toEqual(data.attestation);
    expect(() =>
      parseMarketplaceAttestationEnvelope({ ...envelope, kid: "mp_other" })
    ).toThrow();
  });

  test("publisher signature and key fingerprint bind release bytes", async () => {
    const data = await fixture();
    expect(
      await verifyReleaseSignature(
        data.publisherKeys.publicKey,
        releaseSignaturePayload(
          "acme.loyalty",
          "1.2.0",
          data.trustHash,
          data.bundleHash
        ),
        data.publisherSignature
      )
    ).toBe(true);
    expect(
      await verifyReleaseSignature(
        data.publisherKeys.publicKey,
        releaseSignaturePayload(
          "acme.loyalty",
          "1.2.0",
          data.trustHash,
          "b".repeat(64)
        ),
        data.publisherSignature
      )
    ).toBe(false);
    expect(
      await publisherKeyFingerprint(data.publisherKeys.publicKey)
    ).toBe(data.attestation.publisher.key_fingerprint);
  });
});

describe("marketplace revocation batches", () => {
  async function batch(): Promise<MarketplaceRevocationBatch> {
    return {
      v: 1,
      kind: "edgecart.marketplace.revocations",
      marketplace: "https://marketplace.edgecart.dev",
      epoch: 0,
      from_cursor: 0,
      next_cursor: 1,
      reset: false,
      events: [
        {
          seq: 1,
          event_id: "evt_1",
          action: "yank",
          plugin_id: "acme.loyalty",
          version: "1.2.0",
          remote_release_id: "mrel_1",
          reason_code: "malware",
          reason: "Removed by moderation",
          effective_at: "2026-12-03T10:00:00.000Z",
        },
      ],
      issued_at: "2026-12-03T10:00:01.000Z",
      key_id: "mp_2026_12",
    };
  }

  test("signs and verifies a batch", async () => {
    const keys = await generateReleaseSigningKeyPair();
    const value = await batch();
    const signature = await signMarketplaceRevocationBatch(
      keys.privateKey,
      value
    );
    expect(
      await verifyMarketplaceRevocationBatch(keys.publicKey, value, signature)
    ).toBe(true);
    expect(
      await verifyMarketplaceRevocationBatch(
        keys.publicKey,
        { ...value, next_cursor: 2 },
        signature
      )
    ).toBe(false);
  });

  test("requires a non-negative integer epoch", async () => {
    const value = await batch();
    const { epoch: _epoch, ...withoutEpoch } = value;
    expect(() =>
      parseMarketplaceRevocationBatch(withoutEpoch)
    ).toThrow(/epoch/);
    expect(() =>
      parseMarketplaceRevocationBatch({ ...value, epoch: -1 })
    ).toThrow(/epoch/);
    expect(() =>
      parseMarketplaceRevocationBatch({ ...value, epoch: 1.5 })
    ).toThrow(/epoch/);
    expect(parseMarketplaceRevocationBatch({ ...value, epoch: 2 }).epoch).toBe(2);
  });

  test("signs the epoch as part of the canonical batch", async () => {
    const keys = await generateReleaseSigningKeyPair();
    const value = { ...(await batch()), epoch: 2 };
    const signature = await signMarketplaceRevocationBatch(
      keys.privateKey,
      value
    );
    expect(
      await verifyMarketplaceRevocationBatch(
        keys.publicKey,
        { ...value, epoch: 1 },
        signature
      )
    ).toBe(false);
    expect(
      await verifyMarketplaceRevocationBatch(keys.publicKey, value, signature)
    ).toBe(true);
  });

  test("rejects unordered events and unknown fields", async () => {
    const value = await batch();
    const keys = await generateReleaseSigningKeyPair();
    const signature = await signMarketplaceRevocationBatch(
      keys.privateKey,
      value
    );
    expect(
      await verifyMarketplaceRevocationBatch(
        keys.publicKey,
        {
          ...value,
          events: [
            { ...value.events[0], seq: 2 },
            { ...value.events[0], seq: 1, event_id: "evt_2" },
          ],
          next_cursor: 2,
        },
        signature
      )
    ).toBe(false);
    expect(() =>
      parseMarketplaceRevocationBatch({
        ...value,
        extra: true,
      })
    ).toThrow();
  });
});
