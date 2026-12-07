import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import {
  applyMarketplaceUpdate,
  installMarketplaceRelease,
} from "../../apps/edgecart/src/server/marketplace/installs.ts";
import { encryptMarketplaceToken } from "../../packages/marketplace-api/src/index.ts";
import {
  createCommerceDatabase,
  store,
} from "../../packages/commerce-core/src/index.ts";
import {
  pluginInstallation,
  pluginMarketplaceRevocation,
  pluginMarketplaceUpdate,
  pluginRelease,
  storeMarketplaceConnection,
} from "../../packages/commerce-core/src/schemas/index.ts";
import {
  buildMarketplaceRelease,
  type MarketplaceReleaseFixture,
} from "./marketplace-release-fixture";
import { resetDatabase } from "./helpers";

const ORIGIN = "https://marketplace.test";
const STORE_ID = "str_marketplace_installs";
const KID = "mp_test";
const TOKEN_KEY = "test-marketplace-token-key";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function withFetch<T>(
  handler: (url: string, init?: RequestInit) => Response,
  run: () => Promise<T>
): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    handler(String(input), init)) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

function testEnv(kernel: unknown, publicKey: string): Env {
  return {
    DB: env.DB,
    MARKETPLACE_ORIGIN: ORIGIN,
    MARKETPLACE_TRUSTED_KEYS: JSON.stringify({ [KID]: publicKey }),
    BETTER_AUTH_URL: "https://shop.test",
    BETTER_AUTH_SECRET: "test-secret",
    MARKETPLACE_TOKEN_KEY: TOKEN_KEY,
    EDGECART_VERSION: "0.1.0",
    PLUGIN_KERNEL: kernel,
  } as unknown as Env;
}

/** Serves the fixture release preflight and artifact for a test fetch. */
function releaseEndpoints(fixture: MarketplaceReleaseFixture) {
  return (url: string): Response => {
    if (url.includes("/instance/releases/mrel_1/artifact")) {
      return new Response(fixture.bundle.buffer as ArrayBuffer, {
        status: 200,
        headers: { "content-type": "application/javascript" },
      });
    }
    if (url.includes("/instance/releases/mrel_1")) {
      return json({
        release: fixture.metadata,
        installable: true,
      });
    }
    return json({ error: { code: "not_found", message: "not found" } }, 404);
  };
}

/** A kernel that fails loudly if a revoked release ever reaches it. */
function forbiddenKernel(): unknown {
  const forbidden = async () => {
    throw new Error("kernel must not be called for a revoked release");
  };
  return {
    importMarketplaceRelease: forbidden,
    install: forbidden,
    upgradeInstall: forbidden,
  };
}

async function seedRevocationReceipt(input: {
  db: ReturnType<typeof createCommerceDatabase>;
  id: string;
  pluginId: string;
  version: string;
  epoch?: number;
  seq: number;
  action: string;
}): Promise<void> {
  await input.db.insert(pluginMarketplaceRevocation).values({
    id: input.id,
    storeId: STORE_ID,
    marketplaceOrigin: ORIGIN,
    epoch: input.epoch ?? 0,
    seq: input.seq,
    remoteReleaseId: "mrel_1",
    pluginId: input.pluginId,
    version: input.version,
    action: input.action,
    status: "applied",
  });
}

/** A kernel that records the marketplace import/install/upgrade sequence. */
function successfulKernel(fixture: MarketplaceReleaseFixture) {
  const calls: string[] = [];
  const installation = (releaseId: string) => ({
    id: "plinst_marketplace",
    storeId: STORE_ID,
    releaseId,
    pluginId: fixture.metadata.plugin_id,
    version: fixture.metadata.version,
    status: "active",
    channel: "stable",
    grantedCapabilities: fixture.metadata.manifest.capabilities,
    trustHash: fixture.metadata.trust_hash,
    settings: {},
    installedBy: null,
    lastError: null,
    disabledAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  return {
    calls,
    async importMarketplaceRelease() {
      calls.push("import");
      return {
        id: "plrel_imported",
        source: "marketplace",
        pluginId: fixture.metadata.plugin_id,
        version: fixture.metadata.version,
      };
    },
    async install() {
      calls.push("install");
      return installation("plrel_imported");
    },
    async upgradeInstall() {
      calls.push("upgrade");
      return installation("plrel_imported");
    },
  };
}

/** Seeds a 0.9.0 installation and a 1.0.0 marketplace update target. */
async function seedUpdateScenario(input: {
  db: ReturnType<typeof createCommerceDatabase>;
  fixture: MarketplaceReleaseFixture;
}): Promise<void> {
  const currentFixture = await buildMarketplaceRelease({
    origin: ORIGIN,
    kid: KID,
    version: "0.9.0",
    remoteReleaseId: "mrel_current",
  });
  await input.db.insert(pluginRelease).values({
    id: "plrel_current",
    pluginId: input.fixture.metadata.plugin_id,
    version: "0.9.0",
    manifest: currentFixture.metadata.manifest,
    trustHash: currentFixture.metadata.trust_hash,
    manifestHash: currentFixture.metadata.manifest_hash,
    source: "marketplace",
    bundleKey: "marketplace/0.9.0/bundle.js",
    bundleHash: currentFixture.metadata.bundle_hash,
    marketplaceOrigin: ORIGIN,
    marketplaceReleaseId: "mrel_current",
    marketplacePublisherId: input.fixture.metadata.publisher.id,
    marketplacePublisherNamespace:
      input.fixture.metadata.publisher.namespace,
    publishedAt: new Date(currentFixture.metadata.published_at),
  });
  await input.db.insert(pluginInstallation).values({
    id: "plinst_current",
    storeId: STORE_ID,
    releaseId: "plrel_current",
    pluginId: input.fixture.metadata.plugin_id,
    version: "0.9.0",
    status: "active",
    grantedCapabilities: currentFixture.metadata.manifest.capabilities,
    trustHash: currentFixture.metadata.trust_hash,
    settings: {},
  });
  await input.db.insert(pluginMarketplaceUpdate).values({
    id: "mpupd_revoked_target",
    storeId: STORE_ID,
    pluginId: input.fixture.metadata.plugin_id,
    installationId: "plinst_current",
    currentReleaseId: "plrel_current",
    currentVersion: "0.9.0",
    availableReleaseId: "mrel_1",
    availableVersion: input.fixture.metadata.version,
  });
}

describe("marketplace install flow", () => {
  beforeEach(async () => {
    await resetDatabase();
    const db = createCommerceDatabase(env.DB);
    await db.insert(store).values({
      id: STORE_ID,
      name: "Marketplace installs",
      handle: "marketplace-installs",
    });
    await db.insert(storeMarketplaceConnection).values({
      id: "mpconn_installs",
      storeId: STORE_ID,
      marketplaceOrigin: ORIGIN,
      remoteConnectionId: "mpconn_remote",
      status: "active",
      scopes: ["catalog:read", "artifact:read", "updates:read"],
      accessTokenCipher: await encryptMarketplaceToken(TOKEN_KEY, "access"),
      accessExpiresAt: new Date(Date.now() + 3_600_000),
    });
  });

  test("installs a verified marketplace release through the marketplace flow", async () => {
    const db = createCommerceDatabase(env.DB);
    const fixture = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.0.0",
    });
    const calls: string[] = [];
    const kernel = {
      async importMarketplaceRelease() {
        calls.push("import");
        return {
          id: "plrel_imported",
          source: "marketplace",
          pluginId: fixture.metadata.plugin_id,
          version: fixture.metadata.version,
        };
      },
      async install() {
        calls.push("install");
        return {
          id: "plinst_imported",
          storeId: STORE_ID,
          releaseId: "plrel_imported",
          pluginId: fixture.metadata.plugin_id,
          version: fixture.metadata.version,
          status: "active",
          channel: "stable",
          grantedCapabilities: fixture.metadata.manifest.capabilities,
          trustHash: fixture.metadata.trust_hash,
          settings: {},
          installedBy: null,
          lastError: null,
          disabledAt: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
      },
    };

    await withFetch(
      releaseEndpoints(fixture),
      async () => {
        const result = await installMarketplaceRelease({
          db,
          env: testEnv(kernel, fixture.marketplaceKeys.publicKey),
          storeId: STORE_ID,
          remoteReleaseId: "mrel_1",
          trustHash: fixture.metadata.trust_hash,
          grantedCapabilities: fixture.metadata.manifest.capabilities,
        });
        expect(result.pluginReleaseId).toBe("plrel_imported");
        expect(result.pluginInstallation.id).toBe("plinst_imported");
      }
    );

    expect(calls).toEqual(["import", "install"]);
  });

  test("rejects an install when a historical receipt revoked the release", async () => {
    const db = createCommerceDatabase(env.DB);
    const fixture = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.0.0",
    });
    await seedRevocationReceipt({
      db,
      id: "mprev_install_fence",
      pluginId: fixture.metadata.plugin_id,
      version: fixture.metadata.version,
      seq: 1,
      action: "yank",
    });

    await withFetch(releaseEndpoints(fixture), async () => {
      await expect(
        installMarketplaceRelease({
          db,
          env: testEnv(forbiddenKernel(), fixture.marketplaceKeys.publicKey),
          storeId: STORE_ID,
          remoteReleaseId: "mrel_1",
          trustHash: fixture.metadata.trust_hash,
          grantedCapabilities: fixture.metadata.manifest.capabilities,
        })
      ).rejects.toMatchObject({
        type: "conflict",
        code: "marketplace_release_revoked",
      });
    });
  });

  test("rejects an upgrade when a historical receipt revoked the target", async () => {
    const db = createCommerceDatabase(env.DB);
    const fixture = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.0.0",
    });
    await seedUpdateScenario({ db, fixture });
    await seedRevocationReceipt({
      db,
      id: "mprev_upgrade_fence",
      pluginId: fixture.metadata.plugin_id,
      version: fixture.metadata.version,
      seq: 2,
      action: "takedown",
    });

    await withFetch(releaseEndpoints(fixture), async () => {
      await expect(
        applyMarketplaceUpdate({
          db,
          env: testEnv(forbiddenKernel(), fixture.marketplaceKeys.publicKey),
          storeId: STORE_ID,
          pluginId: fixture.metadata.plugin_id,
          trustHash: fixture.metadata.trust_hash,
          grantedCapabilities: fixture.metadata.manifest.capabilities,
        })
      ).rejects.toMatchObject({
        type: "conflict",
        code: "marketplace_release_revoked",
      });
    });
  });

  test("allows an install when a newer epoch reinstates the release", async () => {
    const db = createCommerceDatabase(env.DB);
    const fixture = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.0.0",
    });
    // The connection still reports epoch 0; the receipts live in later epochs
    // that a reset or recreated connection would no longer point at.
    await seedRevocationReceipt({
      db,
      id: "mprev_install_old_yank",
      pluginId: fixture.metadata.plugin_id,
      version: fixture.metadata.version,
      epoch: 2,
      seq: 4,
      action: "yank",
    });
    await seedRevocationReceipt({
      db,
      id: "mprev_install_new_reinstate",
      pluginId: fixture.metadata.plugin_id,
      version: fixture.metadata.version,
      epoch: 3,
      seq: 1,
      action: "reinstate",
    });
    const kernel = successfulKernel(fixture);

    await withFetch(releaseEndpoints(fixture), async () => {
      const result = await installMarketplaceRelease({
        db,
        env: testEnv(kernel, fixture.marketplaceKeys.publicKey),
        storeId: STORE_ID,
        remoteReleaseId: "mrel_1",
        trustHash: fixture.metadata.trust_hash,
        grantedCapabilities: fixture.metadata.manifest.capabilities,
      });
      expect(result.pluginInstallation.id).toBe("plinst_marketplace");
    });

    expect(kernel.calls).toEqual(["import", "install"]);
  });

  test("rejects an install when a newer epoch yanks the release", async () => {
    const db = createCommerceDatabase(env.DB);
    const fixture = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.0.0",
    });
    await seedRevocationReceipt({
      db,
      id: "mprev_install_old_reinstate",
      pluginId: fixture.metadata.plugin_id,
      version: fixture.metadata.version,
      epoch: 2,
      seq: 1,
      action: "reinstate",
    });
    await seedRevocationReceipt({
      db,
      id: "mprev_install_new_yank",
      pluginId: fixture.metadata.plugin_id,
      version: fixture.metadata.version,
      epoch: 3,
      seq: 2,
      action: "yank",
    });

    await withFetch(releaseEndpoints(fixture), async () => {
      await expect(
        installMarketplaceRelease({
          db,
          env: testEnv(forbiddenKernel(), fixture.marketplaceKeys.publicKey),
          storeId: STORE_ID,
          remoteReleaseId: "mrel_1",
          trustHash: fixture.metadata.trust_hash,
          grantedCapabilities: fixture.metadata.manifest.capabilities,
        })
      ).rejects.toMatchObject({
        type: "conflict",
        code: "marketplace_release_revoked",
      });
    });
  });

  test("allows an upgrade when a newer epoch reinstates the target", async () => {
    const db = createCommerceDatabase(env.DB);
    const fixture = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.0.0",
    });
    await seedUpdateScenario({ db, fixture });
    await seedRevocationReceipt({
      db,
      id: "mprev_upgrade_old_yank",
      pluginId: fixture.metadata.plugin_id,
      version: fixture.metadata.version,
      epoch: 2,
      seq: 3,
      action: "takedown",
    });
    await seedRevocationReceipt({
      db,
      id: "mprev_upgrade_new_reinstate",
      pluginId: fixture.metadata.plugin_id,
      version: fixture.metadata.version,
      epoch: 3,
      seq: 1,
      action: "reinstate",
    });
    const kernel = successfulKernel(fixture);

    await withFetch(releaseEndpoints(fixture), async () => {
      const installation = await applyMarketplaceUpdate({
        db,
        env: testEnv(kernel, fixture.marketplaceKeys.publicKey),
        storeId: STORE_ID,
        pluginId: fixture.metadata.plugin_id,
        trustHash: fixture.metadata.trust_hash,
        grantedCapabilities: fixture.metadata.manifest.capabilities,
      });
      expect(installation.id).toBe("plinst_marketplace");
    });

    expect(kernel.calls).toEqual(["import", "upgrade"]);
  });

  test("rejects an upgrade when a newer epoch yanks the target", async () => {
    const db = createCommerceDatabase(env.DB);
    const fixture = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.0.0",
    });
    await seedUpdateScenario({ db, fixture });
    await seedRevocationReceipt({
      db,
      id: "mprev_upgrade_old_reinstate",
      pluginId: fixture.metadata.plugin_id,
      version: fixture.metadata.version,
      epoch: 2,
      seq: 1,
      action: "reinstate",
    });
    await seedRevocationReceipt({
      db,
      id: "mprev_upgrade_new_yank",
      pluginId: fixture.metadata.plugin_id,
      version: fixture.metadata.version,
      epoch: 3,
      seq: 2,
      action: "yank",
    });

    await withFetch(releaseEndpoints(fixture), async () => {
      await expect(
        applyMarketplaceUpdate({
          db,
          env: testEnv(forbiddenKernel(), fixture.marketplaceKeys.publicKey),
          storeId: STORE_ID,
          pluginId: fixture.metadata.plugin_id,
          trustHash: fixture.metadata.trust_hash,
          grantedCapabilities: fixture.metadata.manifest.capabilities,
        })
      ).rejects.toMatchObject({
        type: "conflict",
        code: "marketplace_release_revoked",
      });
    });
  });
});
