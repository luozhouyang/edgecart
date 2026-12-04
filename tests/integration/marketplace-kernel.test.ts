import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import {
  applyMarketplaceRevocation,
  importMarketplaceRelease,
} from "../../apps/edgecart-plugins/src/marketplace.ts";
import {
  computePluginManifestHash,
  computePluginTrustHash,
  encodeBase64,
  generateReleaseSigningKeyPair,
  parsePluginManifest,
  publisherKeyFingerprint,
  releaseSignaturePayload,
  sha256Hex,
  signReleasePayload,
} from "../../packages/plugin-sdk/src/index.ts";
import {
  signMarketplaceReleaseAttestation,
  type MarketplaceReleaseAttestation,
} from "../../packages/marketplace-contract/src/index.ts";
import { createCommerceDatabase } from "../../packages/commerce-core/src/index.ts";
import {
  reinstatePluginRelease,
  yankPluginRelease,
} from "../../packages/plugin-registry/src/index.ts";
import { resetDatabase } from "./helpers";

const ORIGIN = "https://marketplace.edgecart.dev";
const KID = "mp_test";

function fakeBucket() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    bucket: {
      head: async (key: string) => {
        const bytes = objects.get(key);
        return bytes
          ? {
              key,
              size: bytes.byteLength,
              etag: "etag",
              httpEtag: '"etag"',
              uploaded: new Date(),
              customMetadata: {},
              httpMetadata: {},
              checksums: {},
              storageClass: "Standard",
              version: "1",
              range: undefined,
              writeHttpMetadata() {},
            }
          : null;
      },
      put: async (key: string, value: Uint8Array) => {
        objects.set(key, value);
        return {
          key,
          size: value.byteLength,
          etag: "etag",
          httpEtag: '"etag"',
          uploaded: new Date(),
          customMetadata: {},
          httpMetadata: {},
          checksums: {},
          storageClass: "Standard",
          version: "1",
          range: undefined,
          writeHttpMetadata() {},
        };
      },
    } as unknown as R2Bucket,
  };
}

async function fixture(version = "1.2.0") {
  const publisherKeys = await generateReleaseSigningKeyPair();
  const marketplaceKeys = await generateReleaseSigningKeyPair();
  const manifest = parsePluginManifest({
    schemaVersion: 1,
    id: "acme.loyalty",
    name: "Acme Loyalty",
    version,
    publisher: { id: "acme", name: "Acme" },
    engines: { edgecart: ">=0.1.0 <1.0.0" },
    runtime: "sandboxed",
    capabilities: ["discounts:propose"],
    hooks: ["cart:calculate"],
  });
  const bundle = new TextEncoder().encode(
    `export default { fetch() { return new Response("${version}") } }`
  );
  const bundleHash = await sha256Hex(bundle);
  const trustHash = await computePluginTrustHash(manifest);
  const manifestHash = await computePluginManifestHash(manifest);
  const keyFingerprint = await publisherKeyFingerprint(
    publisherKeys.publicKey
  );
  const payload: MarketplaceReleaseAttestation = {
    v: 1,
    kind: "edgecart.marketplace.release",
    marketplace: ORIGIN,
    key_id: KID,
    listing_id: "mplst_1",
    plugin_id: "acme.loyalty",
    version,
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
      verdict: "warn",
      ruleset: "2026-12-01.1",
      report_hash: "a".repeat(64),
    },
    review: "auto_approved",
    published_at: "2026-12-03T10:00:00.000Z",
    pricing: { model: "free" },
  };
  const attestationSignature = await signMarketplaceReleaseAttestation(
    marketplaceKeys.privateKey,
    payload
  );
  const publisherSignature = await signReleasePayload(
    publisherKeys.privateKey,
    releaseSignaturePayload("acme.loyalty", version, trustHash, bundleHash)
  );
  return {
    manifest,
    bundle,
    bundleHash,
    trustHash,
    manifestHash,
    publisherKeys,
    marketplaceKeys,
    payload,
    attestationSignature,
    publisherSignature,
    keyFingerprint,
  };
}

function input(data: Awaited<ReturnType<typeof fixture>>) {
  return {
    marketplaceOrigin: ORIGIN,
    remoteReleaseId: "mrel_1",
    listingId: "mplst_1",
    manifestJson: JSON.stringify(data.manifest),
    bundleBase64: encodeBase64(data.bundle),
    expectedManifestHash: data.manifestHash,
    expectedTrustHash: data.trustHash,
    expectedBundleHash: data.bundleHash,
    expectedBundleSize: data.bundle.byteLength,
    publisher: {
      id: "mppub_1",
      namespace: "acme",
      name: "Acme",
      keyId: "pk_1",
      publicKey: data.publisherKeys.publicKey,
      keyFingerprint: data.keyFingerprint,
    },
    publisherSignature: data.publisherSignature,
    attestation: {
      kid: KID,
      payloadJson: JSON.stringify(data.payload),
      signature: data.attestationSignature,
    },
  };
}

describe("marketplace kernel import", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  test("imports a warn release after verifying the full chain", async () => {
    const data = await fixture();
    const db = createCommerceDatabase(env.DB);
    const bucket = fakeBucket();
    const release = await importMarketplaceRelease({
      db,
      env: {
        DB: env.DB,
        PLUGIN_BUNDLES: bucket.bucket,
        MARKETPLACE_TRUSTED_KEYS: JSON.stringify({
          [KID]: data.marketplaceKeys.publicKey,
        }),
        EDGECART_VERSION: "0.1.0",
      },
      data: input(data),
    });

    expect(release.source).toBe("marketplace");
    expect(release.marketplaceOrigin).toBe(ORIGIN);
    expect(release.manifestHash).toBe(data.manifestHash);
    expect(release.bundleHash).toBe(data.bundleHash);
    expect(release.marketplaceAttestation?.payload.scan.verdict).toBe("warn");
    expect([...bucket.objects.keys()]).toHaveLength(1);
  });

  test("rejects a tampered bundle and an incompatible engine range", async () => {
    const data = await fixture();
    const db = createCommerceDatabase(env.DB);
    const bucket = fakeBucket();
    const tampered = input(data);
    tampered.bundleBase64 = encodeBase64(
      new TextEncoder().encode("export default {}")
    );
    await expect(
      importMarketplaceRelease({
        db,
        env: {
          DB: env.DB,
          PLUGIN_BUNDLES: bucket.bucket,
          MARKETPLACE_TRUSTED_KEYS: JSON.stringify({
            [KID]: data.marketplaceKeys.publicKey,
          }),
          EDGECART_VERSION: "0.1.0",
        },
        data: tampered,
      })
    ).rejects.toMatchObject({ code: "marketplace_bundle_mismatch" });

    const incompatible = await fixture("1.3.0");
    await expect(
      importMarketplaceRelease({
        db,
        env: {
          DB: env.DB,
          PLUGIN_BUNDLES: bucket.bucket,
          MARKETPLACE_TRUSTED_KEYS: JSON.stringify({
            [KID]: incompatible.marketplaceKeys.publicKey,
          }),
          EDGECART_VERSION: "1.0.0",
        },
        data: input(incompatible),
      })
    ).rejects.toMatchObject({ code: "marketplace_incompatible" });
  });

  test("applies marketplace revocations without clearing operator yanks", async () => {
    const data = await fixture();
    const db = createCommerceDatabase(env.DB);
    const bucket = fakeBucket();
    const release = await importMarketplaceRelease({
      db,
      env: {
        DB: env.DB,
        PLUGIN_BUNDLES: bucket.bucket,
        MARKETPLACE_TRUSTED_KEYS: JSON.stringify({
          [KID]: data.marketplaceKeys.publicKey,
        }),
        EDGECART_VERSION: "0.1.0",
      },
      data: input(data),
    });

    const yanked = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        seq: 1,
        remoteReleaseId: "mrel_1",
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "yank",
        reasonCode: "malware",
      },
    });
    expect(yanked?.yankSource).toBe("marketplace");
    expect(yanked?.yankedAt).not.toBeNull();

    const reinstated = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        seq: 2,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "reinstate",
      },
    });
    expect(reinstated?.yankSource).toBeNull();
    expect(reinstated?.yankedAt).toBeNull();
  });

  test("operator yanks survive marketplace reinstates and vice versa", async () => {
    const data = await fixture();
    const db = createCommerceDatabase(env.DB);
    const bucket = fakeBucket();
    const release = await importMarketplaceRelease({
      db,
      env: {
        DB: env.DB,
        PLUGIN_BUNDLES: bucket.bucket,
        MARKETPLACE_TRUSTED_KEYS: JSON.stringify({
          [KID]: data.marketplaceKeys.publicKey,
        }),
        EDGECART_VERSION: "0.1.0",
      },
      data: input(data),
    });

    const operatorYank = await yankPluginRelease(db, release.id);
    expect(operatorYank.yankSource).toBe("operator");

    const afterMarketplaceReinstate = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        seq: 1,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "reinstate",
      },
    });
    expect(afterMarketplaceReinstate?.yankSource).toBe("operator");
    expect(afterMarketplaceReinstate?.yankedAt).not.toBeNull();

    const marketplaceYank = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        seq: 2,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "yank",
        reasonCode: "malware",
      },
    });
    expect(marketplaceYank?.yankSource).toBe("marketplace");

    const afterOperatorReinstate = await reinstatePluginRelease(db, release.id);
    expect(afterOperatorReinstate.yankSource).toBe("marketplace");
    expect(afterOperatorReinstate.yankedAt).not.toBeNull();
  });
});
