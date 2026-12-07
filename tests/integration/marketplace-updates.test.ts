import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";

import {
  applyMarketplaceUpdate,
  checkMarketplaceUpdates,
} from "../../apps/edgecart/src/server/marketplace/installs.ts";
import { syncMarketplaceConnections } from "../../apps/edgecart/src/server/marketplace/sync.ts";
import { encryptMarketplaceToken } from "../../packages/marketplace-api/src/index.ts";
import {
  createCommerceDatabase,
  store,
} from "../../packages/commerce-core/src/index.ts";
import {
  pluginInstallation,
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
const STORE_ID = "str_marketplace_updates";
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

function updatesResponse(fixture: MarketplaceReleaseFixture, currentVersion = "1.0.0") {
  return {
    contract_version: "1.0.0",
    checked_at: "2026-12-03T10:00:00.000Z",
    revocations_seq: 0,
    results: [
      {
        plugin_id: fixture.metadata.plugin_id,
        current_version: currentVersion,
        status: "update_available",
        reason: "",
        release: fixture.metadata,
      },
    ],
  };
}

async function seedInstalled(input: {
  db: ReturnType<typeof createCommerceDatabase>;
  fixture: MarketplaceReleaseFixture;
  version: string;
}) {
  const releaseId = `plrel_installed_${input.version}`;
  await input.db.insert(pluginRelease).values({
    id: releaseId,
    pluginId: input.fixture.metadata.plugin_id,
    version: input.version,
    manifest: input.fixture.metadata.manifest,
    trustHash: input.fixture.metadata.trust_hash,
    manifestHash: input.fixture.metadata.manifest_hash,
    source: "marketplace",
    bundleKey: `marketplace/${input.version}/bundle.js`,
    bundleHash: input.fixture.metadata.bundle_hash,
    marketplaceOrigin: ORIGIN,
    marketplaceReleaseId: `mrel_installed_${input.version}`,
    marketplacePublisherId: input.fixture.metadata.publisher.id,
    marketplacePublisherNamespace:
      input.fixture.metadata.publisher.namespace,
    publishedAt: new Date(input.fixture.metadata.published_at),
  });
  await input.db.insert(pluginInstallation).values({
    id: `plinst_installed_${input.version}`,
    storeId: STORE_ID,
    releaseId,
    pluginId: input.fixture.metadata.plugin_id,
    version: input.version,
    status: "active",
    grantedCapabilities: input.fixture.metadata.manifest.capabilities,
    trustHash: input.fixture.metadata.trust_hash,
    settings: {},
  });
  return releaseId;
}

async function seedConnection(db: ReturnType<typeof createCommerceDatabase>) {
  await db.insert(store).values({
    id: STORE_ID,
    name: "Marketplace updates",
    handle: "marketplace-updates",
  });
  await db.insert(storeMarketplaceConnection).values({
    id: "mpconn_updates",
    storeId: STORE_ID,
    marketplaceOrigin: ORIGIN,
    remoteConnectionId: "mpconn_remote",
    status: "active",
    scopes: ["catalog:read", "artifact:read", "updates:read"],
    accessTokenCipher: await encryptMarketplaceToken(TOKEN_KEY, "access"),
    accessExpiresAt: new Date(Date.now() + 3_600_000),
  });
}

const noopKernel = {
  async importMarketplaceRelease() {
    throw new Error("import must not run");
  },
  async upgradeInstall() {
    throw new Error("upgrade must not run");
  },
};

describe("marketplace update verification", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  test("does not store a tampered update release", async () => {
    const db = createCommerceDatabase(env.DB);
    await seedConnection(db);
    const current = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.0.0",
    });
    await seedInstalled({ db, fixture: current, version: "1.0.0" });
    const candidate = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.1.0",
    });
    // Tamper after the marketplace signed the attestation. The release still
    // claims a different trust contract than the signed payload.
    candidate.metadata.trust_hash = "f".repeat(64);

    await withFetch(
      (url) =>
        url.includes("/instance/updates")
          ? json(updatesResponse(candidate))
          : json({ error: { code: "not_found", message: "not found" } }, 404),
      async () => {
        const updates = await checkMarketplaceUpdates({
          db,
          env: testEnv(noopKernel, candidate.marketplaceKeys.publicKey),
          storeId: STORE_ID,
        });
        expect(updates).toEqual([]);
      }
    );

    const rows = await db
      .select()
      .from(pluginMarketplaceUpdate)
      .where(eq(pluginMarketplaceUpdate.storeId, STORE_ID));
    expect(rows).toHaveLength(0);
  });

  test("ignores and removes downgrade or equal version updates", async () => {
    const db = createCommerceDatabase(env.DB);
    await seedConnection(db);
    const current = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.0.0",
    });
    const releaseId = await seedInstalled({
      db,
      fixture: current,
      version: "1.0.0",
    });
    await db.insert(pluginMarketplaceUpdate).values({
      id: "mpupd_stale",
      storeId: STORE_ID,
      pluginId: current.metadata.plugin_id,
      installationId: "plinst_installed_1.0.0",
      currentReleaseId: releaseId,
      currentVersion: "1.0.0",
      availableReleaseId: "mrel_next",
      availableVersion: "1.1.0",
      status: "available",
    });

    for (const version of ["0.9.0", "1.0.0"]) {
      const candidate = await buildMarketplaceRelease({
        origin: ORIGIN,
        kid: KID,
        version,
        remoteReleaseId: `mrel_${version}`,
      });
      await withFetch(
        (url) =>
          url.includes("/instance/updates")
            ? json(updatesResponse(candidate))
            : json({ error: { code: "not_found", message: "not found" } }, 404),
        async () => {
          const updates = await checkMarketplaceUpdates({
            db,
            env: testEnv(noopKernel, candidate.marketplaceKeys.publicKey),
            storeId: STORE_ID,
          });
          expect(updates).toEqual([]);
        }
      );
    }

    const rows = await db
      .select()
      .from(pluginMarketplaceUpdate)
      .where(eq(pluginMarketplaceUpdate.storeId, STORE_ID));
    expect(rows).toHaveLength(0);
  });

  test("rejects applying an incompatible update", async () => {
    const db = createCommerceDatabase(env.DB);
    await seedConnection(db);
    const current = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.0.0",
    });
    const releaseId = await seedInstalled({
      db,
      fixture: current,
      version: "1.0.0",
    });
    await db.insert(pluginMarketplaceUpdate).values({
      id: "mpupd_incompatible",
      storeId: STORE_ID,
      pluginId: current.metadata.plugin_id,
      installationId: "plinst_installed_1.0.0",
      currentReleaseId: releaseId,
      currentVersion: "1.0.0",
      availableReleaseId: "mrel_incompatible",
      availableVersion: "2.0.0",
      updateKind: "incompatible",
      status: "available",
    });

    await expect(
      applyMarketplaceUpdate({
        db,
        env: testEnv(noopKernel, current.marketplaceKeys.publicKey),
        storeId: STORE_ID,
        pluginId: current.metadata.plugin_id,
        trustHash: current.metadata.trust_hash,
        grantedCapabilities: [],
      })
    ).rejects.toMatchObject({ code: "marketplace_update_incompatible" });
  });

  test("rejects applying a downgrade", async () => {
    const db = createCommerceDatabase(env.DB);
    await seedConnection(db);
    const current = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "1.0.0",
    });
    const releaseId = await seedInstalled({
      db,
      fixture: current,
      version: "1.0.0",
    });
    const older = await buildMarketplaceRelease({
      origin: ORIGIN,
      kid: KID,
      version: "0.9.0",
      remoteReleaseId: "mrel_older",
    });
    await db.insert(pluginMarketplaceUpdate).values({
      id: "mpupd_downgrade",
      storeId: STORE_ID,
      pluginId: current.metadata.plugin_id,
      installationId: "plinst_installed_1.0.0",
      currentReleaseId: releaseId,
      currentVersion: "1.0.0",
      availableReleaseId: "mrel_older",
      availableVersion: "0.9.0",
      updateKind: "upgrade",
      status: "available",
    });

    await withFetch(
      (url) =>
        url.includes("/instance/releases/mrel_older")
          ? json({ release: older.metadata, installable: true })
          : json({ error: { code: "not_found", message: "not found" } }, 404),
      async () => {
        await expect(
          applyMarketplaceUpdate({
            db,
            env: testEnv(noopKernel, older.marketplaceKeys.publicKey),
            storeId: STORE_ID,
            pluginId: current.metadata.plugin_id,
            trustHash: older.metadata.trust_hash,
            grantedCapabilities: [],
          })
        ).rejects.toMatchObject({ code: "marketplace_update_stale" });
      }
    );

    const [installation] = await db
      .select()
      .from(pluginInstallation)
      .where(
        and(
          eq(pluginInstallation.id, "plinst_installed_1.0.0"),
          eq(pluginInstallation.storeId, STORE_ID)
        )
      );
    expect(installation?.version).toBe("1.0.0");
  });

  test("marketplace sync summary has no revocation count", async () => {
    const summary = await syncMarketplaceConnections({
      db: createCommerceDatabase(env.DB),
      env,
      now: new Date("2026-12-05T12:00:00.000Z"),
    });
    expect("revoked" in summary).toBe(false);
    expect(summary).toMatchObject({ stores: 0, updated: 0, failed: 0 });
  });
});
