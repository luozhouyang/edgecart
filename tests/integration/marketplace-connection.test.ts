import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

import {
  disconnectMarketplaceConnection,
  getMarketplaceConnectionDTO,
  marketplaceConnectionClient,
  pollMarketplaceConnection,
  startMarketplaceConnection,
} from "../../apps/edgecart/src/server/marketplace/connection.ts";
import {
  decryptMarketplaceToken,
  encryptMarketplaceToken,
} from "../../packages/marketplace-api/src/index.ts";
import {
  createCommerceDatabase,
  store,
} from "../../packages/commerce-core/src/index.ts";
import {
  pluginMarketplaceRevocation,
  pluginMarketplaceUpdate,
  pluginRelease,
  storeMarketplaceConnectAttempt,
  storeMarketplaceConnection,
} from "../../packages/commerce-core/src/schemas/index.ts";
import { resetDatabase } from "./helpers";

const ORIGIN = "https://marketplace.test";
const STORE_ID = "str_marketplace";

function testEnv(): Env {
  return {
    DB: env.DB,
    MARKETPLACE_ORIGIN: ORIGIN,
    MARKETPLACE_TRUSTED_KEYS: "{}",
    BETTER_AUTH_URL: "https://shop.test",
    BETTER_AUTH_SECRET: "test-secret",
    MARKETPLACE_TOKEN_KEY: "test-marketplace-token-key",
    EDGECART_VERSION: "0.1.0",
  } as unknown as Env;
}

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

describe("marketplace device flow", () => {
  beforeEach(async () => {
    await resetDatabase();
    const db = createCommerceDatabase(env.DB);
    await db.insert(store).values({
      id: STORE_ID,
      name: "Marketplace store",
      handle: "marketplace-store",
    });
  });

  test("stores encrypted tokens and disconnects", async () => {
    const db = createCommerceDatabase(env.DB);
    const calls: string[] = [];
    await withFetch(
      (url) => {
        calls.push(url);
        if (url.endsWith("/oauth/device_authorization")) {
          return json({
            device_code: "dev_code",
            user_code: "ABCD-1234",
            verification_uri: `${ORIGIN}/activate`,
            verification_uri_complete: `${ORIGIN}/activate?user_code=ABCD-1234`,
            expires_in: 900,
            interval: 5,
          });
        }
        if (url.endsWith("/oauth/token")) {
          return json({
            access_token: "access_raw",
            token_type: "Bearer",
            expires_in: 2700,
            refresh_token: "refresh_raw",
            refresh_expires_in: 5_184_000,
            scope: "catalog:read artifact:read updates:read revocations:read",
            connection: {
              id: "mpconn_remote",
              marketplace_origin: ORIGIN,
              instance_origin: "https://shop.test",
              store_id: STORE_ID,
              store_label: "Marketplace store",
              status: "active",
              scopes: [
                "catalog:read",
                "artifact:read",
                "updates:read",
                "revocations:read",
              ],
            },
            marketplace: {
              name: "EdgeCart Marketplace",
              origin: ORIGIN,
              contract_version: "1.0.0",
            },
          });
        }
        if (url.endsWith("/instance/disconnect")) {
          return json({ ok: true });
        }
        return json({ error: { code: "not_found", message: "not found" } }, 404);
      },
      async () => {
        const started = await startMarketplaceConnection({
          db,
          env: testEnv(),
          storeId: STORE_ID,
          actorId: "user_1",
        });
        expect(started.userCode).toBe("ABCD-1234");

        const polled = await pollMarketplaceConnection({
          db,
          env: testEnv(),
          storeId: STORE_ID,
        });
        expect(polled.status).toBe("connected");
        expect(polled.connection?.status).toBe("active");

        const rows = await db
          .select()
          .from(storeMarketplaceConnection)
          .where(eq(storeMarketplaceConnection.storeId, STORE_ID));
        expect(rows[0]?.accessTokenCipher).toMatch(/^mptok:v1:/);
        expect(rows[0]?.accessTokenCipher).not.toContain("access_raw");
        expect(rows[0]?.refreshTokenCipher).not.toContain("refresh_raw");
        expect(rows[0]?.scopes).toHaveLength(4);

        await disconnectMarketplaceConnection({
          db,
          env: testEnv(),
          storeId: STORE_ID,
        });
        const disconnected = await db
          .select()
          .from(storeMarketplaceConnection)
          .where(eq(storeMarketplaceConnection.storeId, STORE_ID));
        expect(disconnected[0]?.status).toBe("disconnected");
        expect(disconnected[0]?.accessTokenCipher).toBeNull();
        expect(calls.some((url) => url.endsWith("/instance/disconnect"))).toBe(
          true
        );
      }
    );
  });

  test("accepts a token response without a refresh token", async () => {
    const db = createCommerceDatabase(env.DB);
    await withFetch(
      (url) => {
        if (url.endsWith("/oauth/device_authorization")) {
          return json({
            device_code: "dev_code_2",
            user_code: "EFGH-5678",
            verification_uri: `${ORIGIN}/activate`,
            verification_uri_complete: `${ORIGIN}/activate?user_code=EFGH-5678`,
            expires_in: 900,
            interval: 5,
          });
        }
        return json({
          access_token: "access_short",
          token_type: "Bearer",
          expires_in: 2700,
          scope: "catalog:read artifact:read updates:read revocations:read",
          connection: {
            id: "mpconn_short",
            marketplace_origin: ORIGIN,
            instance_origin: "https://shop.test",
            store_id: STORE_ID,
            store_label: "Marketplace store",
            status: "active",
            scopes: [
              "catalog:read",
              "artifact:read",
              "updates:read",
              "revocations:read",
            ],
          },
          marketplace: {
            name: "EdgeCart Marketplace",
            origin: ORIGIN,
            contract_version: "1.0.0",
          },
        });
      },
      async () => {
        await startMarketplaceConnection({
          db,
          env: testEnv(),
          storeId: STORE_ID,
        });
        const polled = await pollMarketplaceConnection({
          db,
          env: testEnv(),
          storeId: STORE_ID,
        });
        expect(polled.status).toBe("connected");
        const rows = await db
          .select()
          .from(storeMarketplaceConnection)
          .where(eq(storeMarketplaceConnection.storeId, STORE_ID));
        expect(rows[0]?.refreshTokenCipher).toBeNull();
        expect(rows[0]?.refreshExpiresAt).toBeNull();
      }
    );
  });

  test("rotates the refresh token under the refresh lock", async () => {
    const db = createCommerceDatabase(env.DB);
    const key = "test-marketplace-token-key";
    await db.insert(storeMarketplaceConnection).values({
      id: "mpconn_refresh",
      storeId: STORE_ID,
      marketplaceOrigin: ORIGIN,
      remoteConnectionId: "mpconn_remote",
      status: "active",
      scopes: ["catalog:read", "artifact:read"],
      accessTokenCipher: await encryptMarketplaceToken(key, "old_access"),
      refreshTokenCipher: await encryptMarketplaceToken(key, "old_refresh"),
      accessExpiresAt: new Date(Date.now() - 60_000),
      refreshExpiresAt: new Date(Date.now() + 86_400_000),
    });
    await withFetch(
      (url) => {
        if (url.endsWith("/oauth/token")) {
          return json({
            access_token: "new_access",
            token_type: "Bearer",
            expires_in: 2700,
            refresh_token: "new_refresh",
            refresh_expires_in: 5_184_000,
            scope: "catalog:read artifact:read",
            connection: {
              id: "mpconn_remote",
              marketplace_origin: ORIGIN,
              instance_origin: "https://shop.test",
              store_id: STORE_ID,
              store_label: "Marketplace store",
              status: "active",
              scopes: ["catalog:read", "artifact:read"],
            },
            marketplace: {
              name: "EdgeCart Marketplace",
              origin: ORIGIN,
              contract_version: "1.0.0",
            },
          });
        }
        return json({ error: { code: "not_found", message: "not found" } }, 404);
      },
      async () => {
        await marketplaceConnectionClient({
          db,
          env: testEnv(),
          storeId: STORE_ID,
        });
        const rows = await db
          .select()
          .from(storeMarketplaceConnection)
          .where(eq(storeMarketplaceConnection.id, "mpconn_refresh"));
        expect(rows[0]?.status).toBe("active");
        expect(
          await decryptMarketplaceToken(key, rows[0]!.refreshTokenCipher!)
        ).toBe("new_refresh");
        expect(
          await decryptMarketplaceToken(key, rows[0]!.accessTokenCipher!)
        ).toBe("new_access");
        expect(rows[0]?.refreshLockUntil).toBeNull();
      }
    );
  });

  test("single-flights concurrent refreshes for one connection", async () => {
    const db = createCommerceDatabase(env.DB);
    const key = "test-marketplace-token-key";
    await db.insert(storeMarketplaceConnection).values({
      id: "mpconn_singleflight",
      storeId: STORE_ID,
      marketplaceOrigin: ORIGIN,
      remoteConnectionId: "mpconn_remote",
      status: "active",
      scopes: ["catalog:read", "artifact:read"],
      accessTokenCipher: await encryptMarketplaceToken(key, "old_access"),
      refreshTokenCipher: await encryptMarketplaceToken(key, "old_refresh"),
      accessExpiresAt: new Date(Date.now() - 60_000),
      refreshExpiresAt: new Date(Date.now() + 86_400_000),
    });
    let tokenCalls = 0;
    await withFetch(
      (url) => {
        if (url.endsWith("/oauth/token")) {
          tokenCalls += 1;
          return json({
            access_token: "new_access",
            token_type: "Bearer",
            expires_in: 2700,
            refresh_token: "new_refresh",
            refresh_expires_in: 5_184_000,
            scope: "catalog:read artifact:read",
            connection: {
              id: "mpconn_remote",
              marketplace_origin: ORIGIN,
              instance_origin: "https://shop.test",
              store_id: STORE_ID,
              store_label: "Marketplace store",
              status: "active",
              scopes: ["catalog:read", "artifact:read"],
            },
            marketplace: {
              name: "EdgeCart Marketplace",
              origin: ORIGIN,
              contract_version: "1.0.0",
            },
          });
        }
        return json({ error: { code: "not_found", message: "not found" } }, 404);
      },
      async () => {
        const [first, second] = await Promise.all([
          marketplaceConnectionClient({
            db,
            env: testEnv(),
            storeId: STORE_ID,
          }),
          marketplaceConnectionClient({
            db,
            env: testEnv(),
            storeId: STORE_ID,
          }),
        ]);
        expect(first.client).toBeDefined();
        expect(second.client).toBeDefined();
      }
    );

    expect(tokenCalls).toBe(1);
    const rows = await db
      .select()
      .from(storeMarketplaceConnection)
      .where(eq(storeMarketplaceConnection.id, "mpconn_singleflight"));
    expect(
      await decryptMarketplaceToken(key, rows[0]!.refreshTokenCipher!)
    ).toBe("new_refresh");
    expect(
      await decryptMarketplaceToken(key, rows[0]!.accessTokenCipher!)
    ).toBe("new_access");
    expect(rows[0]?.refreshLockUntil).toBeNull();
  });

  test("connection DTO does not expose origin reset or revocation staleness flags", async () => {
    const db = createCommerceDatabase(env.DB);
    await db.insert(storeMarketplaceConnection).values({
      id: "mpconn_no_reset_flag",
      storeId: STORE_ID,
      marketplaceOrigin: ORIGIN,
      status: "active",
      scopes: ["catalog:read"],
    });

    const current = await getMarketplaceConnectionDTO(db, STORE_ID);
    expect(current).not.toBeNull();
    expect("resetRequired" in current!).toBe(false);
    expect("revocationStale" in current!).toBe(false);
  });

  test("returns a newer unexpired token while another isolate holds the lock", async () => {
    const db = createCommerceDatabase(env.DB);
    const key = "test-marketplace-token-key";
    await db.insert(storeMarketplaceConnection).values({
      id: "mpconn_lock_poll",
      storeId: STORE_ID,
      marketplaceOrigin: ORIGIN,
      remoteConnectionId: "mpconn_remote",
      status: "active",
      scopes: ["catalog:read"],
      accessTokenCipher: await encryptMarketplaceToken(key, "newer_access"),
      refreshTokenCipher: await encryptMarketplaceToken(key, "refresh"),
      accessExpiresAt: new Date(Date.now() + 30_000),
      refreshExpiresAt: new Date(Date.now() + 86_400_000),
      refreshLockUntil: new Date(Date.now() + 60_000),
    });
    let tokenCalls = 0;
    await withFetch(
      (url) => {
        if (url.endsWith("/oauth/token")) tokenCalls += 1;
        return json({ error: { code: "not_found", message: "not found" } }, 404);
      },
      async () => {
        const { client } = await marketplaceConnectionClient({
          db,
          env: testEnv(),
          storeId: STORE_ID,
        });
        expect(client).toBeDefined();
      }
    );

    expect(tokenCalls).toBe(0);
  });

  test("marks the connection reauth_required on invalid_grant", async () => {
    const db = createCommerceDatabase(env.DB);
    const key = "test-marketplace-token-key";
    await db.insert(storeMarketplaceConnection).values({
      id: "mpconn_expired",
      storeId: STORE_ID,
      marketplaceOrigin: ORIGIN,
      remoteConnectionId: "mpconn_remote",
      status: "active",
      scopes: ["catalog:read"],
      accessTokenCipher: await encryptMarketplaceToken(key, "old_access"),
      refreshTokenCipher: await encryptMarketplaceToken(key, "old_refresh"),
      accessExpiresAt: new Date(Date.now() - 60_000),
      refreshExpiresAt: new Date(Date.now() + 86_400_000),
    });
    await withFetch(
      (url) => {
        if (url.endsWith("/oauth/token")) {
          return json(
            { error: "invalid_grant", error_description: "expired" },
            400
          );
        }
        return json({ error: { code: "not_found", message: "not found" } }, 404);
      },
      async () => {
        await expect(
          marketplaceConnectionClient({
            db,
            env: testEnv(),
            storeId: STORE_ID,
          })
        ).rejects.toMatchObject({ code: "marketplace_auth_failed" });
        const rows = await db
          .select()
          .from(storeMarketplaceConnection)
          .where(eq(storeMarketplaceConnection.id, "mpconn_expired"));
        expect(rows[0]?.status).toBe("reauth_required");
        expect(rows[0]?.accessTokenCipher).toBeNull();
        expect(rows[0]?.refreshTokenCipher).toBeNull();
      }
    );
  });

  test("keeps revocation history when switching an origin with no imported releases", async () => {
    const db = createCommerceDatabase(env.DB);
    const oldOrigin = "https://old-marketplace.test";
    await db.insert(storeMarketplaceConnection).values({
      id: "mpconn_old_origin",
      storeId: STORE_ID,
      marketplaceOrigin: oldOrigin,
      status: "disconnected",
      scopes: [],
      revocationCursor: 7,
      revocationEpoch: 3,
    });
    await db.insert(pluginMarketplaceUpdate).values({
      id: "mpupd_old",
      storeId: STORE_ID,
      pluginId: "old.plugin",
      currentVersion: "0.9.0",
    });
    await db.insert(pluginMarketplaceRevocation).values({
      id: "mprev_old",
      storeId: STORE_ID,
      marketplaceOrigin: oldOrigin,
      seq: 1,
      remoteReleaseId: "mrel_old",
      pluginId: "old.plugin",
      version: "0.9.0",
      action: "yank",
    });

    await withFetch(
      (url) => {
        if (url.endsWith("/oauth/device_authorization")) {
          return json({
            device_code: "dev_code_origin",
            user_code: "IJKL-9012",
            verification_uri: `${ORIGIN}/activate`,
            expires_in: 900,
            interval: 5,
          });
        }
        if (url.endsWith("/oauth/token")) {
          return json({
            access_token: "new_access",
            token_type: "Bearer",
            expires_in: 2700,
            refresh_token: "new_refresh",
            refresh_expires_in: 5_184_000,
            scope: "catalog:read",
            connection: {
              id: "mpconn_remote",
              marketplace_origin: ORIGIN,
              instance_origin: "https://shop.test",
              store_id: STORE_ID,
              store_label: "Marketplace store",
              status: "active",
              scopes: ["catalog:read"],
            },
            marketplace: {
              name: "EdgeCart Marketplace",
              origin: ORIGIN,
              contract_version: "1.0.0",
            },
          });
        }
        return json({ error: { code: "not_found", message: "not found" } }, 404);
      },
      async () => {
        const started = await startMarketplaceConnection({
          db,
          env: testEnv(),
          storeId: STORE_ID,
        });
        expect(started.userCode).toBe("IJKL-9012");
        const polled = await pollMarketplaceConnection({
          db,
          env: testEnv(),
          storeId: STORE_ID,
        });
        expect(polled.status).toBe("connected");
      }
    );

    const updates = await db
      .select()
      .from(pluginMarketplaceUpdate)
      .where(eq(pluginMarketplaceUpdate.storeId, STORE_ID));
    expect(updates).toHaveLength(0);

    const receipts = await db
      .select()
      .from(pluginMarketplaceRevocation)
      .where(eq(pluginMarketplaceRevocation.storeId, STORE_ID));
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.marketplaceOrigin).toBe(oldOrigin);

    const connections = await db
      .select()
      .from(storeMarketplaceConnection)
      .where(eq(storeMarketplaceConnection.storeId, STORE_ID));
    expect(connections[0]).toMatchObject({
      marketplaceOrigin: ORIGIN,
      status: "active",
      revocationCursor: 7,
      revocationEpoch: 3,
    });
  });

  test("refuses to move an existing connection to a new origin", async () => {
    const db = createCommerceDatabase(env.DB);
    await db.insert(storeMarketplaceConnection).values({
      id: "mpconn_old",
      storeId: STORE_ID,
      marketplaceOrigin: "https://old-marketplace.test",
      status: "disconnected",
    });
    await db.insert(pluginRelease).values({
      id: "plrel_old",
      pluginId: "old.plugin",
      version: "1.0.0",
      manifest: {} as never,
      trustHash: "a".repeat(64),
      source: "marketplace",
      bundleKey: "old/bundle.js",
      bundleHash: "b".repeat(64),
      publisherId: null,
      reviewStatus: "approved",
      publishedAt: new Date(),
      marketplaceOrigin: "https://old-marketplace.test",
      marketplaceReleaseId: "mrel_old",
    });
    await expect(
      startMarketplaceConnection({
        db,
        env: testEnv(),
        storeId: STORE_ID,
      })
    ).rejects.toMatchObject({ code: "marketplace_origin_changed" });
  });

  test("refuses to connect with old-origin releases and no connection row", async () => {
    const db = createCommerceDatabase(env.DB);
    // The connection row is gone, but an old-origin release still exists.
    // The guard must inspect the instance, not the missing row.
    await db.insert(pluginRelease).values({
      id: "plrel_old_no_connection",
      pluginId: "old.plugin",
      version: "1.0.0",
      manifest: {} as never,
      trustHash: "a".repeat(64),
      source: "marketplace",
      bundleKey: "old/no-connection-bundle.js",
      bundleHash: "b".repeat(64),
      publisherId: null,
      reviewStatus: "approved",
      publishedAt: new Date(),
      marketplaceOrigin: "https://old-marketplace.test",
      marketplaceReleaseId: "mrel_old_no_connection",
    });
    let fetchCalls = 0;

    await withFetch(
      () => {
        fetchCalls += 1;
        return json({ error: { code: "not_found", message: "not found" } }, 404);
      },
      async () => {
        await expect(
          startMarketplaceConnection({
            db,
            env: testEnv(),
            storeId: STORE_ID,
          })
        ).rejects.toMatchObject({
          code: "marketplace_origin_changed",
          message: expect.stringContaining("apps/edgecart/README.md"),
        });
      }
    );

    expect(fetchCalls).toBe(0);
    const connections = await db
      .select()
      .from(storeMarketplaceConnection)
      .where(eq(storeMarketplaceConnection.storeId, STORE_ID));
    expect(connections).toHaveLength(0);
  });

  test("cancels a pending poll with old-origin releases and no connection row", async () => {
    const db = createCommerceDatabase(env.DB);
    await db.insert(pluginRelease).values({
      id: "plrel_old_poll",
      pluginId: "old.plugin",
      version: "1.0.0",
      manifest: {} as never,
      trustHash: "a".repeat(64),
      source: "marketplace",
      bundleKey: "old/poll-bundle.js",
      bundleHash: "b".repeat(64),
      publisherId: null,
      reviewStatus: "approved",
      publishedAt: new Date(),
      marketplaceOrigin: "https://old-marketplace.test",
      marketplaceReleaseId: "mrel_old_poll",
    });
    // A pending attempt can outlive its connection row (for example when an
    // operator deleted the row mid-flow).
    await db.insert(storeMarketplaceConnectAttempt).values({
      id: "mpatt_old_origin",
      storeId: STORE_ID,
      marketplaceOrigin: ORIGIN,
      deviceCodeCipher: await encryptMarketplaceToken(
        "test-marketplace-token-key",
        "dev_code_old_origin"
      ),
      userCode: "OLD1-CLEAN",
      verificationUri: `${ORIGIN}/activate`,
      intervalSeconds: 5,
      expiresAt: new Date(Date.now() + 600_000),
      status: "pending",
    });
    let fetchCalls = 0;

    await withFetch(
      () => {
        fetchCalls += 1;
        return json({ error: { code: "not_found", message: "not found" } }, 404);
      },
      async () => {
        await expect(
          pollMarketplaceConnection({
            db,
            env: testEnv(),
            storeId: STORE_ID,
          })
        ).rejects.toMatchObject({ code: "marketplace_origin_changed" });
      }
    );

    expect(fetchCalls).toBe(0);
    const attempts = await db
      .select()
      .from(storeMarketplaceConnectAttempt)
      .where(eq(storeMarketplaceConnectAttempt.id, "mpatt_old_origin"));
    expect(attempts[0]?.status).toBe("cancelled");
    const connections = await db
      .select()
      .from(storeMarketplaceConnection)
      .where(eq(storeMarketplaceConnection.storeId, STORE_ID));
    expect(connections).toHaveLength(0);
  });
});
