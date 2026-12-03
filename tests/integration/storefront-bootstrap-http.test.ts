import { beforeEach, describe, expect, test } from "vitest";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  apiKey,
  ensureDefaultSalesChannel,
  productSalesChannel,
  store,
  storeCurrency,
  storeMember,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";
import type { StorefrontConfig } from "../../apps/edgecart/src/lib/storefront/api.ts";

beforeEach(async () => {
  await resetDatabase();
});

/**
 * The bootstrap route is the only storefront endpoint a browser can call
 * before it holds a key, so these tests go through the real Hono app (CORS,
 * rate limiting, error mapping) rather than the service alone.
 */
async function seedStore(options: { owner?: boolean; defaultRegion?: boolean } = {}) {
  const seeded = await seedPricedVariant();
  const { db, storeId, regionId } = seeded;
  if (options.defaultRegion !== false) {
    await db.update(store).set({ defaultRegionId: regionId });
  }
  // Storefront pricing needs at least one store currency.
  await db.insert(storeCurrency).values({
    id: "scur_http",
    storeId,
    currencyCode: "usd",
    isDefault: true,
  });
  // The auto-provisioned key binds to the default sales channel, so the
  // product has to be visible there for the scoped listing to return it.
  const channel = await ensureDefaultSalesChannel(db, storeId);
  await db.insert(productSalesChannel).values({
    productId: seeded.productId,
    salesChannelId: channel.id,
  });
  if (options.owner !== false) {
    await db.insert(storeMember).values({
      id: "stmem_http",
      storeId,
      userId: "user_owner",
      role: "owner",
    });
  }
  return seeded;
}

describe("GET /api/storefront-config", () => {
  test("reports a dedicated code when the deployment has no store", async () => {
    const res = await app.request("http://localhost/api/storefront-config");

    expect(res.status).toBe(404);
    const body = (await res.json()) as { type: string; code?: string };
    expect(body.type).toBe("not_found");
    expect(body.code).toBe("store_not_configured");
  });

  test("needs no key and returns only public store data", async () => {
    await seedStore();

    const res = await app.request("http://localhost/api/storefront-config");

    expect(res.status).toBe(200);
    const body = (await res.json()) as StorefrontConfig;
    expect(Object.keys(body).sort()).toEqual([
      "default_currency_code",
      "default_region",
      "publishable_key",
      "store",
      "supported_locales",
    ]);
    expect(body.publishable_key).toMatch(/^pk_/);

    const storeBody = body.store;
    expect(storeBody.handle).toBe("test-store");
    // No admin or provider data may leak through the key-free path.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toMatch(/secret/i);
    expect(serialized).not.toMatch(/sk_/);
    expect(serialized).not.toContain("stmem_http");
  });

  test("the returned key authenticates the storefront API", async () => {
    await seedStore();
    const config = await app.request("http://localhost/api/storefront-config");
    const { publishable_key: key } = (await config.json()) as {
      publishable_key: string;
    };

    const res = await app.request(
      "http://localhost/api/store/products?limit=1",
      { headers: { "x-publishable-api-key": key } }
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { products: { handle: string }[] };
    expect(body.products.map((row) => row.handle)).toContain("test-product");
  });

  test("resolves a store by handle and 404s for an unknown one", async () => {
    await seedStore();

    const found = await app.request(
      "http://localhost/api/storefront-config?handle=TEST-STORE"
    );
    expect(found.status).toBe(200);

    const missing = await app.request(
      "http://localhost/api/storefront-config?handle=nope"
    );
    expect(missing.status).toBe(404);
    const body = (await missing.json()) as { type: string };
    expect(body.type).toBe("not_found");
  });

  test("a store without an owner cannot be provisioned a key", async () => {
    await seedStore({ owner: false });

    const res = await app.request("http://localhost/api/storefront-config");

    expect(res.status).toBe(200);
    const body = (await res.json()) as { publishable_key: string | null };
    expect(body.publishable_key).toBeNull();
  });

  test("the key-free route never mints a second key", async () => {
    const { db, storeId } = await seedStore();

    const first = await app.request("http://localhost/api/storefront-config");
    const second = await app.request("http://localhost/api/storefront-config");
    const firstKey = ((await first.json()) as { publishable_key: string })
      .publishable_key;
    const secondKey = ((await second.json()) as { publishable_key: string })
      .publishable_key;
    expect(secondKey).toBe(firstKey);

    const keys = await db.select({ id: apiKey.id }).from(apiKey);
    expect(keys).toHaveLength(1);
  });
});
