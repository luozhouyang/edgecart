import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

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
import {
  createCommerceDatabase,
  store,
} from "../../packages/commerce-core/src/index.ts";
import {
  pluginInstallation,
  pluginMarketplaceRevocation,
  pluginRelease,
} from "../../packages/commerce-core/src/schemas/index.ts";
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
        epoch: 0,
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
        epoch: 0,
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
        epoch: 0,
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
        epoch: 0,
        seq: 2,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "yank",
        reasonCode: "malware",
      },
    });
    expect(marketplaceYank?.yankSource).toBe("operator");
    expect(marketplaceYank?.marketplaceRevokedAt).not.toBeNull();

    await expect(reinstatePluginRelease(db, release.id)).rejects.toMatchObject({
      code: "marketplace_release_revoked",
    });

    const afterFinalMarketplaceReinstate = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        epoch: 0,
        seq: 3,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "reinstate",
      },
    });
    expect(afterFinalMarketplaceReinstate?.yankSource).toBe("operator");
    expect(afterFinalMarketplaceReinstate?.yankedAt).not.toBeNull();
    expect(afterFinalMarketplaceReinstate?.marketplaceRevokedAt).toBeNull();
  });

  test("marketplace reinstate does not clear an operator yank", async () => {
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

    const marketplaceYank = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        epoch: 0,
        seq: 1,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "yank",
        reasonCode: "malware",
      },
    });
    expect(marketplaceYank?.yankSource).toBe("marketplace");

    const operatorYank = await yankPluginRelease(db, release.id);
    expect(operatorYank.yankSource).toBe("operator");

    const reinstated = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        epoch: 0,
        seq: 2,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "reinstate",
      },
    });
    expect(reinstated?.yankSource).toBe("operator");
    expect(reinstated?.yankedAt).not.toBeNull();
    expect(reinstated?.marketplaceRevokedAt).toBeNull();
  });

  test("applies a revocation consumed before the release was imported", async () => {
    const data = await fixture();
    const db = createCommerceDatabase(env.DB);
    const bucket = fakeBucket();
    const storeId = "str_tombstone";
    await db.insert(store).values({
      id: storeId,
      name: "Tombstone store",
      handle: "tombstone-store",
    });
    await db.insert(pluginMarketplaceRevocation).values({
      id: "mprev_tombstone",
      storeId,
      marketplaceOrigin: ORIGIN,
      seq: 3,
      remoteReleaseId: "mrel_1",
      pluginId: "acme.loyalty",
      version: "1.2.0",
      action: "yank",
      reasonCode: "malware",
      status: "ignored",
    });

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
      data: { ...input(data), storeId },
    });
    expect(release.yankSource).toBe("marketplace");
    expect(release.yankedAt).not.toBeNull();
    expect(release.marketplaceRevocationSeq).toBe(3);
  });

  test("ignores a revocation event older than the applied sequence", async () => {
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
        epoch: 0,
        seq: 5,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "yank",
      },
    });
    expect(yanked?.yankedAt).not.toBeNull();

    const staleReinstate = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        epoch: 0,
        seq: 4,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "reinstate",
      },
    });
    expect(staleReinstate?.yankSource).toBe("marketplace");
    expect(staleReinstate?.yankedAt).not.toBeNull();

    const currentReinstate = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        epoch: 0,
        seq: 6,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "reinstate",
      },
    });
    expect(currentReinstate?.yankSource).toBeNull();
    expect(currentReinstate?.yankedAt).toBeNull();
  });

  test("orders revocations by epoch before sequence", async () => {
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

    const firstEpoch = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        epoch: 1,
        seq: 5,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "yank",
        reasonCode: "malware",
      },
    });
    expect(firstEpoch?.marketplaceRevocationEpoch).toBe(1);
    expect(firstEpoch?.marketplaceRevocationSeq).toBe(5);

    // A newer epoch supersedes any sequence in the old epoch.
    const secondEpoch = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        epoch: 2,
        seq: 1,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "reinstate",
      },
    });
    expect(secondEpoch?.marketplaceRevocationEpoch).toBe(2);
    expect(secondEpoch?.marketplaceRevocationSeq).toBe(1);
    expect(secondEpoch?.yankedAt).toBeNull();

    // A delayed event from the old epoch must not undo the newer epoch.
    const staleEpoch = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        epoch: 1,
        seq: 6,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "yank",
      },
    });
    expect(staleEpoch?.marketplaceRevocationEpoch).toBe(2);
    expect(staleEpoch?.marketplaceRevocationSeq).toBe(1);
    expect(staleEpoch?.yankedAt).toBeNull();
  });

  test("marketplace reinstate respects per-hook capacity", async () => {
    const data = await fixture();
    const db = createCommerceDatabase(env.DB);
    const bucket = fakeBucket();
    const storeId = "str_reinstate_capacity";
    await db.insert(store).values({
      id: storeId,
      name: "Capacity store",
      handle: "capacity-store",
    });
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
      data: { ...input(data), storeId },
    });

    const seedHookInstall = async (index: number) => {
      const pluginId = `acme.capacity${index}`;
      const manifest = parsePluginManifest({
        schemaVersion: 1,
        id: pluginId,
        name: `Capacity ${index}`,
        version: "1.0.0",
        runtime: "sandboxed",
        capabilities: [],
        hooks: ["cart:calculate"],
      });
      const releaseId = `plrel_capacity_${index}`;
      await db.insert(pluginRelease).values({
        id: releaseId,
        pluginId,
        version: "1.0.0",
        manifest,
        trustHash: `${index}`.repeat(64),
        source: "local",
        bundleKey: `bundles/${pluginId}.js`,
        bundleHash: "c".repeat(64),
        publishedAt: new Date(),
      });
      await db.insert(pluginInstallation).values({
        id: `plinst_capacity_${index}`,
        storeId,
        releaseId,
        pluginId,
        version: "1.0.0",
        status: "active",
        grantedCapabilities: [],
        trustHash: `${index}`.repeat(64),
        settings: {},
      });
    };
    for (let index = 0; index < 3; index += 1) {
      await seedHookInstall(index);
    }
    await db.insert(pluginInstallation).values({
      id: "plinst_capacity_target",
      storeId,
      releaseId: release.id,
      pluginId: release.pluginId,
      version: release.version,
      status: "active",
      grantedCapabilities: release.manifest.capabilities,
      trustHash: release.trustHash,
      settings: {},
    });

    await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        epoch: 0,
        seq: 1,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "yank",
        reasonCode: "malware",
      },
    });

    await expect(
      applyMarketplaceRevocation({
        db,
        data: {
          marketplaceOrigin: ORIGIN,
          epoch: 0,
          seq: 2,
          remoteReleaseId: release.marketplaceReleaseId!,
          pluginId: "acme.loyalty",
          version: "1.2.0",
          action: "reinstate",
        },
      })
    ).rejects.toMatchObject({ code: "plugin_capacity_exceeded" });

    const revoked = await db
      .select()
      .from(pluginRelease)
      .where(eq(pluginRelease.id, release.id));
    expect(revoked[0]?.marketplaceRevokedAt).not.toBeNull();
  });

  test("marketplace reinstate succeeds under capacity", async () => {
    const data = await fixture();
    const db = createCommerceDatabase(env.DB);
    const bucket = fakeBucket();
    const storeId = "str_reinstate_under_capacity";
    await db.insert(store).values({
      id: storeId,
      name: "Capacity store",
      handle: "capacity-store-under",
    });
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
      data: { ...input(data), storeId },
    });

    for (let index = 0; index < 2; index += 1) {
      const pluginId = `acme.capacity${index}`;
      const manifest = parsePluginManifest({
        schemaVersion: 1,
        id: pluginId,
        name: `Capacity ${index}`,
        version: "1.0.0",
        runtime: "sandboxed",
        capabilities: [],
        hooks: ["cart:calculate"],
      });
      const releaseId = `plrel_capacity_${index}`;
      await db.insert(pluginRelease).values({
        id: releaseId,
        pluginId,
        version: "1.0.0",
        manifest,
        trustHash: `${index}`.repeat(64),
        source: "local",
        bundleKey: `bundles/${pluginId}.js`,
        bundleHash: "c".repeat(64),
        publishedAt: new Date(),
      });
      await db.insert(pluginInstallation).values({
        id: `plinst_capacity_${index}`,
        storeId,
        releaseId,
        pluginId,
        version: "1.0.0",
        status: "active",
        grantedCapabilities: [],
        trustHash: `${index}`.repeat(64),
        settings: {},
      });
    }
    await db.insert(pluginInstallation).values({
      id: "plinst_capacity_target",
      storeId,
      releaseId: release.id,
      pluginId: release.pluginId,
      version: release.version,
      status: "active",
      grantedCapabilities: release.manifest.capabilities,
      trustHash: release.trustHash,
      settings: {},
    });

    await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        epoch: 0,
        seq: 1,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "yank",
      },
    });

    const reinstated = await applyMarketplaceRevocation({
      db,
      data: {
        marketplaceOrigin: ORIGIN,
        epoch: 0,
        seq: 2,
        remoteReleaseId: release.marketplaceReleaseId!,
        pluginId: "acme.loyalty",
        version: "1.2.0",
        action: "reinstate",
      },
    });
    expect(reinstated?.marketplaceRevokedAt).toBeNull();
    expect(reinstated?.yankedAt).toBeNull();
  });
});
