import { beforeEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";

import { pluginAuditLog, pluginConsent, pluginPublisherKey, pluginReview, pluginUsage, type CommerceDatabase } from "../../packages/commerce-core/src/index.ts";
import type { PluginReleaseDTO } from "@edgecart/contract";
import {
  approvePluginRelease,
  createPluginPublisher,
  createPluginPublisherKey,
  generateReleaseSigningKeyPair,
  hashPublisherApiKey,
  listPluginPublisherKeys,
  listRegistryReleases,
  publishRegistryRelease,
  rejectPluginRelease,
  reinstatePluginRelease,
  releaseSignaturePayload,
  revokePluginPublisherKey,
  signReleasePayload,
  suspendPluginPublisher,
  submitPluginReleaseForReview,
  verifyPublisherApiKey,
  yankPluginRelease,
} from "../../packages/plugin-registry/src/index.ts";
import {
  getActivePluginInstallationsForHook,
  installPluginRelease,
  invokePluginHook,
  rollbackPluginInstallation,
  setPluginInstallationEnabled,
  updatePluginInstallationSettings,
  upgradePluginInstallation,
  type PluginRunner,
} from "../../packages/plugin-runtime/src/index.ts";
import {
  computePluginTrustHash,
  parsePluginManifest,
  type PluginManifest,
} from "../../packages/plugin-sdk/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

const TOKEN_SECRET = "test-plugin-token-secret";

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function manifest(
  overrides: Partial<PluginManifest> = {}
): PluginManifest {
  return parsePluginManifest({
    schemaVersion: 1,
    id: "acme.loyalty",
    name: "Acme Loyalty",
    version: "1.0.0",
    runtime: "sandboxed",
    capabilities: ["discounts:propose"],
    hooks: ["cart:calculate"],
    ...overrides,
  });
}

let db: CommerceDatabase;
let storeId = "";
let signingKeys: { publicKey: string; privateKey: string };
let publisherId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  signingKeys = await generateReleaseSigningKeyPair();
  const publisher = await createPluginPublisher(db, {
    name: "Acme",
    email: "dev@acme.example",
    homepage: "https://acme.example",
    publicKey: signingKeys.publicKey,
  });
  publisherId = publisher.id;
});

async function publishSigned(
  pluginManifest: PluginManifest,
  options: { publisherId?: string } = {}
): Promise<PluginReleaseDTO> {
  const trustHash = await computePluginTrustHash(pluginManifest);
  const bundle = `export default { fetch() { return new Response("${pluginManifest.id}@${pluginManifest.version}"); } };`;
  const bundleHash = await sha256Hex(bundle);
  const signature = await signReleasePayload(
    signingKeys.privateKey,
    releaseSignaturePayload(
      pluginManifest.id,
      pluginManifest.version,
      trustHash,
      bundleHash
    )
  );
  return await publishRegistryRelease({
    db,
    manifest: pluginManifest,
    bundleKey: `bundles/${pluginManifest.id}/${pluginManifest.version}/${bundleHash}.js`,
    bundleHash,
    publisherId: options.publisherId ?? publisherId,
    signature,
  });
}

async function publishApproved(
  pluginManifest: PluginManifest
): Promise<PluginReleaseDTO> {
  const release = await publishSigned(pluginManifest);
  await approvePluginRelease(db, release.id, {
    reviewerId: "user_admin",
    note: "looks good",
  });
  return release;
}

async function install(
  release: PluginReleaseDTO,
  pluginManifest: PluginManifest
) {
  return await installPluginRelease({
    db,
    storeId,
    releaseId: release.id,
    grantedCapabilities: pluginManifest.capabilities,
    trustHash: release.trust_hash,
    actorId: "user_admin",
  });
}

describe("registry publishers and API keys", () => {
  test("stores only a hash and prefix, verifies a key once, and enforces revocation", async () => {
    const created = await createPluginPublisherKey(db, publisherId, "CI deploy");
    expect(created.key).toMatch(/^ec_sk_[A-Za-z0-9_-]{43}$/);
    expect(created.publisherKey.prefix).toBe(created.key.slice(0, 8));
    expect(created.publisherKey).not.toHaveProperty("key_hash");

    const [stored] = await db
      .select()
      .from(pluginPublisherKey)
      .where(eq(pluginPublisherKey.id, created.publisherKey.id));
    expect(stored.keyHash).toBe(await hashPublisherApiKey(created.key));
    expect(stored.keyHash).not.toBe(created.key);

    const verified = await verifyPublisherApiKey(db, created.key);
    expect(verified.status).toBe("ok");
    if (verified.status === "ok") {
      expect(verified.publisher.id).toBe(publisherId);
      expect(verified.publisher.status).toBe("active");
    }

    const keys = await listPluginPublisherKeys(db, publisherId, {
      activeOnly: true,
    });
    expect(keys).toHaveLength(1);
    expect(keys[0].last_used_at).not.toBeNull();

    await expect(
      verifyPublisherApiKey(db, "ec_sk_this_key_does_not_exist")
    ).resolves.toEqual({ status: "invalid" });

    await revokePluginPublisherKey(
      db,
      publisherId,
      created.publisherKey.id
    );
    await expect(
      verifyPublisherApiKey(db, created.key)
    ).resolves.toEqual({ status: "invalid" });
  });

  test("suspends a publisher, rejecting its keys and publishes", async () => {
    const created = await createPluginPublisherKey(db, publisherId, "deploy");
    await suspendPluginPublisher(db, publisherId);

    const verification = await verifyPublisherApiKey(db, created.key);
    expect(verification.status).toBe("suspended");

    await expect(publishSigned(manifest())).rejects.toMatchObject({
      type: "not_allowed",
    });
  });

  test("rejects a duplicate publisher name and an undecodable public key", async () => {
    await expect(
      createPluginPublisher(db, {
        name: "Acme",
        publicKey: signingKeys.publicKey,
      })
    ).rejects.toMatchObject({ type: "duplicate_error" });

    await expect(
      createPluginPublisher(db, {
        name: "Broken",
        publicKey: "not-a-key",
      })
    ).rejects.toMatchObject({ type: "invalid_data" });
  });
});

describe("release review and visibility", () => {
  test("publishes pending, records review rows, and installs only after approval", async () => {
    const pluginManifest = manifest();
    const release = await publishSigned(pluginManifest);
    expect(release.review_status).toBe("pending");
    expect(release.publisher_id).toBe(publisherId);
    expect(release.signature).not.toBeNull();

    await expect(install(release, pluginManifest)).rejects.toMatchObject({
      type: "conflict",
    });

    const pending = await listRegistryReleases(db, {
      reviewStatus: "pending",
    });
    expect(pending.count).toBe(1);
    expect(pending.releases[0].publisher?.name).toBe("Acme");
    expect(pending.releases[0].publisher?.public_key).toBe(
      signingKeys.publicKey
    );

    const decision = await approvePluginRelease(db, release.id, {
      reviewerId: "user_admin",
      note: "approved",
    });
    expect(decision.release.review_status).toBe("approved");
    expect(decision.review).toMatchObject({
      release_id: release.id,
      status: "approved",
      reviewer_id: "user_admin",
      note: "approved",
    });

    expect(
      await db
        .select()
        .from(pluginReview)
        .where(eq(pluginReview.releaseId, release.id))
    ).toHaveLength(2);

    const installed = await install(release, pluginManifest);
    expect(installed.version).toBe("1.0.0");

    await expect(
      install(release, pluginManifest)
    ).rejects.toMatchObject({ type: "conflict" });

    await expect(
      approvePluginRelease(db, release.id)
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("concurrent approvals commit exactly one review row", async () => {
    const release = await publishSigned(manifest());
    const results = await Promise.allSettled([
      approvePluginRelease(db, release.id, { reviewerId: "user_a" }),
      approvePluginRelease(db, release.id, { reviewerId: "user_b" }),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected")
    ).toHaveLength(1);

    const reviews = await db
      .select()
      .from(pluginReview)
      .where(eq(pluginReview.releaseId, release.id));
    expect(
      reviews.filter((review) => review.status === "approved")
    ).toHaveLength(1);
  });

  test("concurrent resubmits commit exactly one pending review row", async () => {
    const release = await publishSigned(manifest({ version: "0.8.0" }));
    await rejectPluginRelease(db, release.id, { reviewerId: "user_review" });
    const before = await db
      .select()
      .from(pluginReview)
      .where(eq(pluginReview.releaseId, release.id));

    const results = await Promise.allSettled([
      submitPluginReleaseForReview(db, release.id),
      submitPluginReleaseForReview(db, release.id),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(1);

    const after = await db
      .select()
      .from(pluginReview)
      .where(eq(pluginReview.releaseId, release.id));
    expect(after).toHaveLength(before.length + 1);
  });

  test("rejects a release and keeps it uninstallable", async () => {
    const pluginManifest = manifest({ version: "0.9.0" });
    const release = await publishSigned(pluginManifest);
    const decision = await rejectPluginRelease(db, release.id, {
      reviewerId: "user_admin",
      note: "unsafe storage access",
    });
    expect(decision.release.review_status).toBe("rejected");

    await expect(install(release, pluginManifest)).rejects.toMatchObject({
      type: "conflict",
    });
    await expect(
      approvePluginRelease(db, release.id)
    ).rejects.toMatchObject({ type: "conflict" });

    const approved = await listRegistryReleases(db, {
      reviewStatus: "approved",
    });
    expect(approved.count).toBe(0);
  });

  test("rejects invalid signatures, tampered trust hashes and duplicates", async () => {
    const pluginManifest = manifest();
    const trustHash = await computePluginTrustHash(pluginManifest);
    const bundleHash = await sha256Hex("bundle");

    await expect(
      publishRegistryRelease({
        db,
        manifest: pluginManifest,
        bundleKey: `bundles/${pluginManifest.id}/${pluginManifest.version}/${bundleHash}.js`,
        bundleHash,
        publisherId,
        signature: "AAAA",
      })
    ).rejects.toMatchObject({ type: "invalid_data" });

    const validSignature = await signReleasePayload(
      signingKeys.privateKey,
      releaseSignaturePayload(
        pluginManifest.id,
        pluginManifest.version,
        trustHash,
        bundleHash
      )
    );
    await expect(
      publishRegistryRelease({
        db,
        manifest: pluginManifest,
        bundleKey: `bundles/${pluginManifest.id}/${pluginManifest.version}/${bundleHash}.js`,
        bundleHash,
        publisherId,
        signature: validSignature,
        trustHash: "f".repeat(64),
      })
    ).rejects.toMatchObject({ type: "conflict" });

    await publishSigned(pluginManifest);
    await expect(publishSigned(pluginManifest)).rejects.toMatchObject({
      type: "duplicate_error",
    });
  });

  test("binds a plugin id to its first publisher", async () => {
    await publishSigned(manifest({ version: "1.0.0" }));

    const otherKeys = await generateReleaseSigningKeyPair();
    const other = await createPluginPublisher(db, {
      name: "Other",
      email: "dev@other.example",
      homepage: null,
      publicKey: otherKeys.publicKey,
    });
    const takeover = manifest({ version: "2.0.0" });
    const trustHash = await computePluginTrustHash(takeover);
    const bundleHash = await sha256Hex("takeover-bundle");
    const signature = await signReleasePayload(
      otherKeys.privateKey,
      releaseSignaturePayload(
        takeover.id,
        takeover.version,
        trustHash,
        bundleHash
      )
    );
    await expect(
      publishRegistryRelease({
        db,
        manifest: takeover,
        bundleKey: `bundles/${takeover.id}/${takeover.version}/${bundleHash}.js`,
        bundleHash,
        publisherId: other.id,
        signature,
      })
    ).rejects.toMatchObject({
      type: "conflict",
      message: expect.stringContaining("owned by another publisher"),
    });
  });

  test("rejects a manifest publisher that impersonates another publisher", async () => {
    await expect(
      publishSigned(
        manifest({
          version: "1.0.1",
          publisher: { id: "acme", name: "Someone Else" },
        })
      )
    ).rejects.toMatchObject({
      type: "invalid_data",
      message: expect.stringContaining("authenticated publisher"),
    });
  });

  test("filters and paginates the registry listing", async () => {
    await publishSigned(manifest({ version: "1.0.0" }));
    await publishSigned(manifest({ version: "1.1.0" }));
    await publishSigned(
      manifest({ id: "acme.gate", name: "Acme Gate", version: "1.0.0" })
    );

    const page = await listRegistryReleases(db, { limit: 2, offset: 0 });
    expect(page.count).toBe(3);
    expect(page.releases).toHaveLength(2);
    expect(page.limit).toBe(2);

    const filtered = await listRegistryReleases(db, {
      pluginId: "acme.gate",
    });
    expect(filtered.count).toBe(1);
    expect(filtered.releases[0].plugin_id).toBe("acme.gate");

    const clamped = await listRegistryReleases(db, { limit: 5_000 });
    expect(clamped.limit).toBe(100);
  });
});

describe("kill switch and upgrades", () => {
  test("yanking a release stops active hooks immediately and blocks installs", async () => {
    const pluginManifest = manifest();
    const release = await publishApproved(pluginManifest);
    await install(release, pluginManifest);

    expect(
      await getActivePluginInstallationsForHook(db, storeId, "cart:calculate")
    ).toHaveLength(1);

    await yankPluginRelease(db, release.id);
    expect(
      await getActivePluginInstallationsForHook(db, storeId, "cart:calculate")
    ).toHaveLength(0);

    const secondManifest = manifest({ version: "2.0.0" });
    const second = await publishApproved(secondManifest);
    await yankPluginRelease(db, second.id);
    await expect(
      install(second, secondManifest)
    ).rejects.toMatchObject({ type: "conflict" });

    const reinstated = await reinstatePluginRelease(db, release.id);
    expect(reinstated.yanked_at).toBeNull();
    expect(
      await getActivePluginInstallationsForHook(db, storeId, "cart:calculate")
    ).toHaveLength(1);
  });

  test("refuses to reinstate a release past the hook capacity", async () => {
    const definitions = ["acme.cap1", "acme.cap2", "acme.cap3", "acme.cap4"].map(
      (id) => manifest({ id, name: id })
    );
    const releases: PluginReleaseDTO[] = [];
    for (const definition of definitions.slice(0, 3)) {
      const release = await publishApproved(definition);
      releases.push(release);
      await install(release, definition);
    }

    await yankPluginRelease(db, releases[2].id);
    const fourth = await publishApproved(definitions[3]);
    await install(fourth, definitions[3]);

    await expect(
      reinstatePluginRelease(db, releases[2].id)
    ).rejects.toMatchObject({
      type: "conflict",
      code: "plugin_capacity_exceeded",
    });
  });

  test("upgrades and rolls back through one consented helper, preserving settings and status", async () => {
    const v1 = manifest({ version: "1.0.0" });
    const v2 = manifest({ version: "2.0.0" });
    const v3 = manifest({ version: "3.0.0" });
    const r1 = await publishApproved(v1);
    const r2 = await publishApproved(v2);
    const r3 = await publishSigned(v3); // stays pending

    const installed = await install(r1, v1);
    const withSettings = await updatePluginInstallationSettings(
      db,
      storeId,
      installed.id,
      { pointsPerUnit: 2 }
    );
    expect(withSettings.settings).toEqual({ pointsPerUnit: 2 });

    const upgraded = await upgradePluginInstallation({
      db,
      storeId,
      installId: installed.id,
      releaseId: r2.id,
      trustHash: r2.trust_hash,
      grantedCapabilities: v2.capabilities,
      actorId: "user_admin",
    });
    expect(upgraded.version).toBe("2.0.0");
    expect(upgraded.release_id).toBe(r2.id);
    expect(upgraded.settings).toEqual({ pointsPerUnit: 2 });
    expect(upgraded.status).toBe("active");

    await expect(
      upgradePluginInstallation({
        db,
        storeId,
        installId: installed.id,
        releaseId: r2.id,
        trustHash: r2.trust_hash,
        grantedCapabilities: v2.capabilities,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    await expect(
      upgradePluginInstallation({
        db,
        storeId,
        installId: installed.id,
        releaseId: r3.id,
        trustHash: r3.trust_hash,
        grantedCapabilities: v3.capabilities,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    await expect(
      upgradePluginInstallation({
        db,
        storeId,
        installId: installed.id,
        releaseId: r1.id,
        trustHash: "0".repeat(64),
        grantedCapabilities: v1.capabilities,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const rolledBack = await rollbackPluginInstallation({
      db,
      storeId,
      installId: installed.id,
      releaseId: r1.id,
      trustHash: r1.trust_hash,
      grantedCapabilities: v1.capabilities,
      actorId: "user_admin",
    });
    expect(rolledBack.version).toBe("1.0.0");
    expect(rolledBack.settings).toEqual({ pointsPerUnit: 2 });

    const consents = await db
      .select()
      .from(pluginConsent)
      .where(eq(pluginConsent.installationId, installed.id));
    expect(consents).toHaveLength(3);
    expect(consents.map((row) => row.releaseId).sort()).toEqual(
      [r1.id, r2.id, r1.id].sort()
    );

    const audits = await db
      .select()
      .from(pluginAuditLog)
      .where(eq(pluginAuditLog.installId, installed.id));
    const upgrades = audits.filter((row) => row.action === "plugin.upgrade");
    expect(upgrades).toHaveLength(2);
    expect(
      upgrades.map((row) => (row.detail as { direction: string }).direction)
    ).toContain("downgrade");

    // A disabled installation stays disabled across an upgrade.
    await setPluginInstallationEnabled(db, storeId, installed.id, false);
    const upgradedAgain = await upgradePluginInstallation({
      db,
      storeId,
      installId: installed.id,
      releaseId: r2.id,
      trustHash: r2.trust_hash,
      grantedCapabilities: v2.capabilities,
      actorId: "user_admin",
    });
    expect(upgradedAgain.status).toBe("disabled");
    expect(upgradedAgain.version).toBe("2.0.0");
  });

  test("concurrent upgrades commit exactly one consent row", async () => {
    const v1 = manifest({ version: "1.0.0" });
    const v2 = manifest({ version: "2.0.0" });
    const r1 = await publishApproved(v1);
    const r2 = await publishApproved(v2);
    const installed = await install(r1, v1);

    const results = await Promise.allSettled([
      upgradePluginInstallation({
        db,
        storeId,
        installId: installed.id,
        releaseId: r2.id,
        trustHash: r2.trust_hash,
        grantedCapabilities: v2.capabilities,
      }),
      upgradePluginInstallation({
        db,
        storeId,
        installId: installed.id,
        releaseId: r2.id,
        trustHash: r2.trust_hash,
        grantedCapabilities: v2.capabilities,
      }),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toHaveLength(1);

    const consents = await db
      .select()
      .from(pluginConsent)
      .where(eq(pluginConsent.installationId, installed.id));
    expect(consents.map((row) => row.releaseId).sort()).toEqual(
      [r1.id, r2.id].sort()
    );
  });
});

describe("usage metering", () => {
  test("counts invocations and errors per installation and UTC month", async () => {
    const pluginManifest = manifest();
    const release = await publishApproved(pluginManifest);
    const installed = await install(release, pluginManifest);

    const okRunner: PluginRunner = {
      async run() {
        return { ok: true, value: { adjustments: [] } };
      },
    };
    await invokePluginHook({
      db,
      storeId,
      hook: "cart:calculate",
      payload: {},
      context: { requestId: "req_usage_ok", currency: "usd" },
      runner: okRunner,
      tokenSecret: TOKEN_SECRET,
    });

    const failRunner: PluginRunner = {
      async run() {
        return { ok: false, error: { code: "BOOM" } };
      },
    };
    await expect(
      invokePluginHook({
        db,
        storeId,
        hook: "cart:calculate",
        payload: {},
        context: { requestId: "req_usage_fail", currency: "usd" },
        runner: failRunner,
        tokenSecret: TOKEN_SECRET,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const rows = await db
      .select()
      .from(pluginUsage)
      .where(eq(pluginUsage.installId, installed.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].period).toBe(new Date().toISOString().slice(0, 7));
    expect(rows[0].invocations).toBe(2);
    expect(rows[0].errors).toBe(1);
  });
});
