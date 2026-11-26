import { beforeEach, describe, expect, test } from "vitest";

import { eq } from "drizzle-orm";

import {
  apiKey,
  authenticatePublishableKey,
  createApiKeyForStore,
  resolveStorefrontConfig,
  store,
  storeCurrency,
  storeMember,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant, testDb } from "./helpers";

beforeEach(async () => {
  await resetDatabase();
});

/** Extends the priced-variant seed with an owner member for key provisioning. */
async function seedStorefront(options: { owner?: boolean } = {}) {
  const seeded = await seedPricedVariant();
  const { db, storeId } = seeded;

  await db.update(store).set({ defaultRegionId: seeded.regionId });

  if (options.owner !== false) {
    await db.insert(storeMember).values({
      id: "stmem_test",
      storeId,
      userId: "user_owner",
      role: "owner",
    });
  }

  return seeded;
}

describe("resolveStorefrontConfig", () => {
  test("auto-provisions a publishable key that authenticates", async () => {
    const { db, storeId, regionId } = await seedStorefront();

    const config = await resolveStorefrontConfig(db);

    expect(config.store.id).toBe(storeId);
    expect(config.store.handle).toBe("test-store");
    expect(config.default_region?.id).toBe(regionId);
    expect(config.default_currency_code).toBeNull();
    expect(config.publishable_key).toMatch(/^pk_/);

    const auth = await authenticatePublishableKey(
      db,
      config.publishable_key!
    );
    expect(auth.storeId).toBe(storeId);
    expect(auth.salesChannelIds.length).toBeGreaterThan(0);

    // The raw token is stored separately so later reads keep working.
    const second = await resolveStorefrontConfig(db);
    expect(second.publishable_key).toBe(config.publishable_key);
  });

  test("reports the store's default currency when no region exists", async () => {
    const { db, storeId } = await seedStorefront();
    await db.update(store).set({ defaultRegionId: null });
    await db.insert(storeCurrency).values({
      id: "scur_default",
      storeId,
      currencyCode: "usd",
      isDefault: true,
    });

    const config = await resolveStorefrontConfig(db);
    expect(config.default_region?.id).toBe("reg_test");
    expect(config.default_currency_code).toBe("usd");
  });

  test("returns the newest live publishable key and ignores revoked keys", async () => {
    const { db, storeId } = await seedStorefront();

    const older = await createApiKeyForStore(db, storeId, "user_owner", {
      title: "Older",
      type: "publishable",
    });
    const revoked = await createApiKeyForStore(db, storeId, "user_owner", {
      title: "Revoked",
      type: "publishable",
    });
    await db
      .update(apiKey)
      .set({ revokedAt: new Date() })
      .where(eq(apiKey.id, revoked.id));

    const config = await resolveStorefrontConfig(db);
    expect(config.publishable_key).toBe(older.token);
  });

  test("never returns a secret key as the publishable key", async () => {
    const { db, storeId } = await seedStorefront();

    await createApiKeyForStore(db, storeId, "user_owner", {
      title: "Server key",
      type: "secret",
    });
    const publishable = await createApiKeyForStore(
      db,
      storeId,
      "user_owner",
      { title: "Browser key", type: "publishable" }
    );

    const config = await resolveStorefrontConfig(db);
    expect(config.publishable_key).toBe(publishable.token);

    const [secretRow] = await db
      .select({ publicToken: apiKey.publicToken })
      .from(apiKey)
      .where(eq(apiKey.type, "secret"))
      .limit(1);
    expect(secretRow?.publicToken).toBeNull();
  });

  test("a store without an owner yields a null key instead of failing", async () => {
    const { db } = await seedStorefront({ owner: false });

    const config = await resolveStorefrontConfig(db);
    expect(config.publishable_key).toBeNull();
    expect(config.store.handle).toBe("test-store");
  });

  test("resolves a store by handle and rejects unknown handles", async () => {
    const { db, storeId } = await seedStorefront();

    const byHandle = await resolveStorefrontConfig(db, "TEST-STORE");
    expect(byHandle.store.id).toBe(storeId);

    await expect(
      resolveStorefrontConfig(db, "missing-store")
    ).rejects.toMatchObject({ type: "not_found" });
  });
});
