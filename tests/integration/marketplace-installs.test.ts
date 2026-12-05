import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import { installMarketplaceRelease } from "../../apps/edgecart/src/server/marketplace/installs.ts";
import { encryptMarketplaceToken } from "../../packages/marketplace-api/src/index.ts";
import {
  createCommerceDatabase,
  store,
} from "../../packages/commerce-core/src/index.ts";
import { storeMarketplaceConnection } from "../../packages/commerce-core/src/schemas/index.ts";
import { buildMarketplaceRelease } from "./marketplace-release-fixture";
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
      (url) => {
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
        return json(
          { error: { code: "not_found", message: "not found" } },
          404
        );
      },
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
});
