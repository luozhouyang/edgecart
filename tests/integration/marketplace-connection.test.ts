import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

import {
  disconnectMarketplaceConnection,
  pollMarketplaceConnection,
  startMarketplaceConnection,
} from "../../apps/edgecart/src/server/marketplace/connection.ts";
import {
  createCommerceDatabase,
  store,
} from "../../packages/commerce-core/src/index.ts";
import {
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
});
