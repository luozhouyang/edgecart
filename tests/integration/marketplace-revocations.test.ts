import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";

import { syncMarketplaceRevocations } from "../../apps/edgecart/src/server/marketplace/revocations.ts";
import { encryptMarketplaceToken } from "../../packages/marketplace-api/src/index.ts";
import {
  createCommerceDatabase,
  store,
} from "../../packages/commerce-core/src/index.ts";
import {
  pluginMarketplaceRevocation,
  pluginMarketplaceUpdate,
  pluginRelease,
  storeMarketplaceConnection,
} from "../../packages/commerce-core/src/schemas/index.ts";
import {
  generateReleaseSigningKeyPair,
  signMarketplaceRevocationBatch,
  type MarketplaceRevocationBatch,
} from "../../packages/marketplace-contract/src/index.ts";
import { resetDatabase } from "./helpers";

const ORIGIN = "https://marketplace.test";
const STORE_ID = "str_revocations";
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

function testEnv(
  kernel: unknown,
  marketplacePublicKey: string
): Env {
  return {
    DB: env.DB,
    MARKETPLACE_ORIGIN: ORIGIN,
    MARKETPLACE_TRUSTED_KEYS: JSON.stringify({
      [KID]: marketplacePublicKey,
    }),
    BETTER_AUTH_URL: "https://shop.test",
    BETTER_AUTH_SECRET: "test-secret",
    MARKETPLACE_TOKEN_KEY: TOKEN_KEY,
    EDGECART_VERSION: "0.1.0",
    PLUGIN_KERNEL: kernel,
  } as unknown as Env;
}

async function seedConnection(db: ReturnType<typeof createCommerceDatabase>) {
  await db.insert(store).values({
    id: STORE_ID,
    name: "Revocation store",
    handle: "revocation-store",
  });
  await db.insert(storeMarketplaceConnection).values({
    id: "mpconn_revocations",
    storeId: STORE_ID,
    marketplaceOrigin: ORIGIN,
    remoteConnectionId: "mpconn_remote",
    status: "active",
    scopes: ["revocations:read", "updates:read"],
    accessTokenCipher: await encryptMarketplaceToken(TOKEN_KEY, "access"),
    accessExpiresAt: new Date(Date.now() + 3_600_000),
    revocationCursor: 10,
    revocationEpoch: 1,
  });
}

function batch(epoch: number, seq: number): MarketplaceRevocationBatch {
  return {
    v: 1,
    kind: "edgecart.marketplace.revocations",
    marketplace: ORIGIN,
    epoch,
    from_cursor: 0,
    next_cursor: seq,
    reset: true,
    events: [
      {
        seq,
        event_id: `evt_${epoch}_${seq}`,
        action: "yank",
        plugin_id: "acme.loyalty",
        version: "1.0.0",
        remote_release_id: "mrel_1",
        reason_code: "malware",
        effective_at: "2026-12-03T10:00:00.000Z",
      },
    ],
    issued_at: "2026-12-03T10:00:01.000Z",
    key_id: KID,
  };
}

describe("marketplace revocation sync epochs", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  test("a new epoch resets receipts and replays low sequence numbers", async () => {
    const db = createCommerceDatabase(env.DB);
    await seedConnection(db);
    await db.insert(pluginMarketplaceRevocation).values({
      id: "mprev_epoch_1",
      storeId: STORE_ID,
      marketplaceOrigin: ORIGIN,
      epoch: 1,
      seq: 10,
      remoteReleaseId: "mrel_1",
      pluginId: "acme.loyalty",
      version: "1.0.0",
      action: "yank",
      status: "applied",
    });
    await db.insert(pluginMarketplaceUpdate).values({
      id: "mpupd_epoch_1",
      storeId: STORE_ID,
      pluginId: "acme.loyalty",
      currentVersion: "1.0.0",
      availableVersion: "1.1.0",
      status: "available",
    });
    await db.insert(pluginRelease).values({
      id: "plrel_epoch_guard",
      pluginId: "acme.loyalty",
      version: "1.0.0",
      manifest: {} as never,
      trustHash: "a".repeat(64),
      source: "marketplace",
      bundleKey: "marketplace/old/bundle.js",
      bundleHash: "b".repeat(64),
      marketplaceOrigin: ORIGIN,
      marketplaceReleaseId: "mrel_1",
      marketplaceRevocationSeq: 10,
      marketplaceRevokedAt: new Date(),
      publishedAt: new Date(),
    });

    const keys = await generateReleaseSigningKeyPair();
    const next = batch(2, 1);
    const signature = await signMarketplaceRevocationBatch(
      keys.privateKey,
      next
    );
    const calls: Array<{ epoch: number; seq: number }> = [];
    const requestedUrls: string[] = [];

    await withFetch(
      (url) => {
        if (url.includes("/instance/revocations")) {
          requestedUrls.push(url);
          return json({ batch: next, signature });
        }
        return json({ error: { code: "not_found", message: "not found" } }, 404);
      },
      async () => {
        const result = await syncMarketplaceRevocations({
          db,
          env: testEnv(
            {
              applyMarketplaceRevocation: async (input: {
                epoch: number;
                seq: number;
              }) => {
                calls.push({ epoch: input.epoch, seq: input.seq });
                return { id: "plrel_epoch_guard" };
              },
            },
            keys.publicKey
          ),
          storeId: STORE_ID,
        });
        expect(result).toMatchObject({ applied: 1, cursor: 1 });
      }
    );

    expect(calls).toEqual([{ epoch: 2, seq: 1 }]);
    // The instance must report its current epoch so a restored server feed
    // can force a replay instead of continuing from an incomparable cursor.
    expect(requestedUrls).toHaveLength(1);
    expect(new URL(requestedUrls[0]!).searchParams.get("epoch")).toBe("1");
    const connection = await db
      .select()
      .from(storeMarketplaceConnection)
      .where(eq(storeMarketplaceConnection.id, "mpconn_revocations"));
    expect(connection[0]?.revocationEpoch).toBe(2);
    expect(connection[0]?.revocationCursor).toBe(1);
    expect(connection[0]?.lastRevocationSyncAt).not.toBeNull();
    const receipts = await db
      .select()
      .from(pluginMarketplaceRevocation)
      .where(eq(pluginMarketplaceRevocation.storeId, STORE_ID));
    expect(receipts).toHaveLength(1);
    expect(receipts[0]?.epoch).toBe(2);
    expect(receipts[0]?.seq).toBe(1);
    const updates = await db
      .select()
      .from(pluginMarketplaceUpdate)
      .where(eq(pluginMarketplaceUpdate.storeId, STORE_ID));
    expect(updates).toHaveLength(0);
    const release = await db
      .select()
      .from(pluginRelease)
      .where(eq(pluginRelease.id, "plrel_epoch_guard"));
    // Epoch ordering supersedes sequence guards; the reset must not unlock a
    // release by nulling the sequence recorded in an older epoch.
    expect(release[0]?.marketplaceRevocationSeq).toBe(10);
  });

  test("rejects a batch from an older epoch", async () => {
    const db = createCommerceDatabase(env.DB);
    await seedConnection(db);
    const keys = await generateReleaseSigningKeyPair();
    const stale = batch(0, 1);
    const signature = await signMarketplaceRevocationBatch(
      keys.privateKey,
      stale
    );

    await withFetch(
      (url) =>
        url.includes("/instance/revocations")
          ? json({ batch: stale, signature })
          : json({ error: { code: "not_found", message: "not found" } }, 404),
      async () => {
        await expect(
          syncMarketplaceRevocations({
            db,
            env: testEnv(
              {
                applyMarketplaceRevocation: async () => ({}),
              },
              keys.publicKey
            ),
            storeId: STORE_ID,
          })
        ).rejects.toMatchObject({
          code: "marketplace_revocation_epoch_mismatch",
        });
      }
    );

    const connection = await db
      .select()
      .from(storeMarketplaceConnection)
      .where(eq(storeMarketplaceConnection.id, "mpconn_revocations"));
    expect(connection[0]?.revocationEpoch).toBe(1);
    expect(connection[0]?.revocationCursor).toBe(10);
  });
});
