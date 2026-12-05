import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

import { resetMarketplaceOrigin } from "../../apps/edgecart/src/server/marketplace/reset.ts";
import {
  startMarketplaceConnection,
} from "../../apps/edgecart/src/server/marketplace/connection.ts";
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
  storeMarketplaceConnectAttempt,
  storeMarketplaceConnection,
} from "../../packages/commerce-core/src/schemas/index.ts";
import { resetDatabase } from "./helpers";

const OLD_ORIGIN = "https://old-marketplace.test";
const NEW_ORIGIN = "https://marketplace.test";
const STORE_A = "str_reset_a";
const STORE_B = "str_reset_b";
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

function testEnv(): Env {
  return {
    DB: env.DB,
    MARKETPLACE_ORIGIN: NEW_ORIGIN,
    MARKETPLACE_TRUSTED_KEYS: "{}",
    BETTER_AUTH_URL: "https://shop.test",
    BETTER_AUTH_SECRET: "test-secret",
    MARKETPLACE_TOKEN_KEY: TOKEN_KEY,
    EDGECART_VERSION: "0.1.0",
  } as unknown as Env;
}

function releaseValues(input: {
  id: string;
  storeId: string;
  origin: string;
  pluginId: string;
}) {
  return {
    id: input.id,
    pluginId: input.pluginId,
    version: "1.0.0",
    manifest: {} as never,
    trustHash: "a".repeat(64),
    source: "marketplace" as const,
    bundleKey: `marketplace/${input.id}.js`,
    bundleHash: "b".repeat(64),
    marketplaceOrigin: input.origin,
    marketplaceReleaseId: `mrel_${input.id}`,
    publishedAt: new Date(),
  };
}

describe("marketplace origin reset", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  test("removes old-origin data globally and allows reconnecting", async () => {
    const db = createCommerceDatabase(env.DB);
    await db.insert(store).values([
      { id: STORE_A, name: "Store A", handle: "store-a" },
      { id: STORE_B, name: "Store B", handle: "store-b" },
    ]);
    await db.insert(storeMarketplaceConnection).values([
      {
        id: "mpconn_old_a",
        storeId: STORE_A,
        marketplaceOrigin: OLD_ORIGIN,
        remoteConnectionId: "remote_old_a",
        status: "active",
        scopes: [],
        accessTokenCipher: await encryptMarketplaceToken(TOKEN_KEY, "access"),
        accessExpiresAt: new Date(Date.now() + 3_600_000),
      },
      {
        id: "mpconn_old_b",
        storeId: STORE_B,
        marketplaceOrigin: OLD_ORIGIN,
        remoteConnectionId: "remote_old_b",
        status: "active",
        scopes: [],
      },
    ]);
    await db.insert(storeMarketplaceConnectAttempt).values({
      id: "mpatt_old",
      storeId: STORE_A,
      marketplaceOrigin: OLD_ORIGIN,
      deviceCodeCipher: "cipher",
      userCode: "ABCD-1234",
      verificationUri: `${OLD_ORIGIN}/activate`,
      expiresAt: new Date(Date.now() + 60_000),
      status: "cancelled",
    });
    await db.insert(pluginRelease).values([
      releaseValues({
        id: "plrel_old_a",
        storeId: STORE_A,
        origin: OLD_ORIGIN,
        pluginId: "acme.olda",
      }),
      releaseValues({
        id: "plrel_old_b",
        storeId: STORE_B,
        origin: OLD_ORIGIN,
        pluginId: "acme.oldb",
      }),
      releaseValues({
        id: "plrel_new_a",
        storeId: STORE_A,
        origin: NEW_ORIGIN,
        pluginId: "acme.newa",
      }),
    ]);
    await db.insert(pluginInstallation).values([
      {
        id: "plinst_old_a",
        storeId: STORE_A,
        releaseId: "plrel_old_a",
        pluginId: "acme.olda",
        version: "1.0.0",
        status: "active",
        grantedCapabilities: [],
        trustHash: "a".repeat(64),
        settings: {},
      },
      {
        id: "plinst_old_b",
        storeId: STORE_B,
        releaseId: "plrel_old_b",
        pluginId: "acme.oldb",
        version: "1.0.0",
        status: "active",
        grantedCapabilities: [],
        trustHash: "a".repeat(64),
        settings: {},
      },
      {
        id: "plinst_new_a",
        storeId: STORE_A,
        releaseId: "plrel_new_a",
        pluginId: "acme.newa",
        version: "1.0.0",
        status: "active",
        grantedCapabilities: [],
        trustHash: "a".repeat(64),
        settings: {},
      },
    ]);
    await db.insert(pluginMarketplaceRevocation).values([
      {
        id: "mprev_old",
        storeId: STORE_A,
        marketplaceOrigin: OLD_ORIGIN,
        epoch: 0,
        seq: 1,
        remoteReleaseId: "mrel_plrel_old_a",
        pluginId: "acme.olda",
        version: "1.0.0",
        action: "yank",
        status: "applied",
      },
      {
        id: "mprev_new",
        storeId: STORE_A,
        marketplaceOrigin: NEW_ORIGIN,
        epoch: 0,
        seq: 1,
        remoteReleaseId: "mrel_plrel_new_a",
        pluginId: "acme.newa",
        version: "1.0.0",
        action: "yank",
        status: "applied",
      },
    ]);
    await db.insert(pluginMarketplaceUpdate).values([
      {
        id: "mpupd_old",
        storeId: STORE_A,
        pluginId: "acme.olda",
        currentVersion: "1.0.0",
        availableVersion: "1.1.0",
      },
      {
        id: "mpupd_new",
        storeId: STORE_A,
        pluginId: "acme.newa",
        currentVersion: "1.0.0",
        availableVersion: "1.1.0",
      },
    ]);

    await resetMarketplaceOrigin({
      db,
      env: testEnv(),
      storeId: STORE_A,
      confirm: "reset-marketplace",
    });

    const releases = await db.select().from(pluginRelease);
    expect(releases.map((entry) => entry.id)).toEqual(["plrel_new_a"]);
    const installations = await db.select().from(pluginInstallation);
    expect(installations.map((entry) => entry.id)).toEqual(["plinst_new_a"]);
    const receipts = await db.select().from(pluginMarketplaceRevocation);
    expect(receipts.map((entry) => entry.id)).toEqual(["mprev_new"]);
    const updates = await db.select().from(pluginMarketplaceUpdate);
    expect(updates.map((entry) => entry.id)).toEqual(["mpupd_new"]);
    const connections = await db.select().from(storeMarketplaceConnection);
    expect(connections).toHaveLength(0);
    const attempts = await db.select().from(storeMarketplaceConnectAttempt);
    expect(attempts).toHaveLength(0);

    await withFetch(
      (url) =>
        url.endsWith("/oauth/device_authorization")
          ? json({
              device_code: "dev_code",
              user_code: "WXYZ-9876",
              verification_uri: `${NEW_ORIGIN}/activate`,
              verification_uri_complete: `${NEW_ORIGIN}/activate?user_code=WXYZ-9876`,
              expires_in: 900,
              interval: 5,
            })
          : json({ error: { code: "not_found", message: "not found" } }, 404),
      async () => {
        const started = await startMarketplaceConnection({
          db,
          env: testEnv(),
          storeId: STORE_A,
        });
        expect(started.userCode).toBe("WXYZ-9876");
      }
    );
    const newAttempts = await db
      .select()
      .from(storeMarketplaceConnectAttempt)
      .where(eq(storeMarketplaceConnectAttempt.storeId, STORE_A));
    expect(newAttempts).toHaveLength(1);
    expect(newAttempts[0]?.marketplaceOrigin).toBe(NEW_ORIGIN);
  });

  test("requires the explicit confirmation phrase", async () => {
    const db = createCommerceDatabase(env.DB);
    await db.insert(store).values({
      id: STORE_A,
      name: "Store A",
      handle: "store-a",
    });
    await db.insert(storeMarketplaceConnection).values({
      id: "mpconn_old_a",
      storeId: STORE_A,
      marketplaceOrigin: OLD_ORIGIN,
      status: "disconnected",
      scopes: [],
    });

    await expect(
      resetMarketplaceOrigin({
        db,
        env: testEnv(),
        storeId: STORE_A,
        confirm: "reset",
      })
    ).rejects.toMatchObject({
      code: "marketplace_reset_confirmation_required",
    });
    const connections = await db.select().from(storeMarketplaceConnection);
    expect(connections).toHaveLength(1);
  });

  test("refuses while a revocation replay is pending", async () => {
    const db = createCommerceDatabase(env.DB);
    await db.insert(store).values({
      id: STORE_A,
      name: "Store A",
      handle: "store-a",
    });
    await db.insert(storeMarketplaceConnection).values({
      id: "mpconn_old_a",
      storeId: STORE_A,
      marketplaceOrigin: OLD_ORIGIN,
      status: "active",
      scopes: [],
    });
    await db.insert(pluginMarketplaceRevocation).values({
      id: "mprev_pending",
      storeId: STORE_A,
      marketplaceOrigin: OLD_ORIGIN,
      epoch: 1,
      seq: 1,
      remoteReleaseId: "mrel_1",
      pluginId: "acme.old",
      version: "1.0.0",
      action: "yank",
      status: "pending",
    });

    await expect(
      resetMarketplaceOrigin({
        db,
        env: testEnv(),
        storeId: STORE_A,
        confirm: "reset-marketplace",
      })
    ).rejects.toMatchObject({ code: "marketplace_reset_in_progress" });
  });
});
