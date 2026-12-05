import { beforeEach, describe, expect, test } from "vitest";

import { eq } from "drizzle-orm";

import {
  apiKey,
  authenticatePublishableKey,
  createApiKeyForStore,
  resolveStorefrontConfig,
  store,
  storeCurrency,
  storeLocale,
  storeMember,
} from "../../packages/commerce/src/index.ts";
import { createApiKeySchema } from "../../packages/api-schemas/src/index.ts";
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
    expect(config.defaultRegion?.id).toBe(regionId);
    expect(config.defaultCurrencyCode).toBeNull();
    expect(config.publishableKey).toMatch(/^pk_/);

    const auth = await authenticatePublishableKey(
      db,
      config.publishableKey!
    );
    expect(auth.storeId).toBe(storeId);
    expect(auth.salesChannelIds.length).toBeGreaterThan(0);

    // The raw token is stored separately so later reads keep working.
    const second = await resolveStorefrontConfig(db);
    expect(second.publishableKey).toBe(config.publishableKey);
  });

  test("returns the store's configured locales for the switcher", async () => {
    const { db, storeId } = await seedStorefront();
    // Primary locale first: creation order must win over alphabetical order.
    await db.insert(storeLocale).values([
      {
        id: "sloc_fr",
        storeId,
        localeCode: "fr-FR",
        createdAt: new Date("2024-01-01T00:00:00Z"),
      },
      {
        id: "sloc_en",
        storeId,
        localeCode: "en-US",
        createdAt: new Date("2024-02-01T00:00:00Z"),
      },
    ]);

    const config = await resolveStorefrontConfig(db);
    expect(config.supportedLocales).toEqual(["fr-FR", "en-US"]);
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
    expect(config.defaultRegion?.id).toBe("reg_test");
    expect(config.defaultCurrencyCode).toBe("usd");
  });

  test("provisions one deterministic storefront key under concurrent first requests", async () => {
    const { db, storeId } = await seedStorefront();

    const configs = await Promise.all([
      resolveStorefrontConfig(db),
      resolveStorefrontConfig(db),
      resolveStorefrontConfig(db),
    ]);
    const tokens = new Set(configs.map((config) => config.publishableKey));
    expect(tokens.size).toBe(1);
    expect([...tokens][0]).toMatch(/^pk_/);

    const keys = await db
      .select({ id: apiKey.id })
      .from(apiKey)
      .where(eq(apiKey.type, "publishable"));
    expect(keys).toHaveLength(1);
    expect(keys[0]?.id).toContain(storeId);
  });

  test("keeps using the designated storefront key when a newer key exists", async () => {
    const { db, storeId } = await seedStorefront();
    const initial = await resolveStorefrontConfig(db);

    const newer = await createApiKeyForStore(
      db,
      storeId,
      "user_owner",
      createApiKeySchema.parse({
        title: "Another channel",
        type: "publishable",
      })
    );
    await db
      .update(apiKey)
      .set({ createdAt: new Date(Date.now() + 60_000) })
      .where(eq(apiKey.id, newer.id));

    const config = await resolveStorefrontConfig(db);
    expect(config.publishableKey).toBe(initial.publishableKey);
  });

  test("returns the newest live publishable key and ignores revoked keys", async () => {
    const { db, storeId } = await seedStorefront();

    const older = await createApiKeyForStore(
      db,
      storeId,
      "user_owner",
      createApiKeySchema.parse({
        title: "Older",
        type: "publishable",
      })
    );
    const revoked = await createApiKeyForStore(
      db,
      storeId,
      "user_owner",
      createApiKeySchema.parse({
        title: "Revoked",
        type: "publishable",
      })
    );
    await db
      .update(apiKey)
      .set({ revokedAt: new Date() })
      .where(eq(apiKey.id, revoked.id));

    const config = await resolveStorefrontConfig(db);
    expect(config.publishableKey).toBe(older.token);
  });

  test("does not mint a replacement when every publishable key is revoked", async () => {
    const { db, storeId } = await seedStorefront();
    const key = await createApiKeyForStore(
      db,
      storeId,
      "user_owner",
      createApiKeySchema.parse({ title: "Storefront", type: "publishable" })
    );
    await db
      .update(apiKey)
      .set({ revokedAt: new Date() })
      .where(eq(apiKey.id, key.id));
    const before = await db.select({ id: apiKey.id }).from(apiKey);

    const config = await resolveStorefrontConfig(db);
    expect(config.publishableKey).toBeNull();

    const after = await db.select({ id: apiKey.id }).from(apiKey);
    expect(after).toHaveLength(before.length);
  });

  test("does not mint a replacement when the only key is a legacy key without a public token", async () => {
    const { db, storeId } = await seedStorefront();
    await createApiKeyForStore(
      db,
      storeId,
      "user_owner",
      createApiKeySchema.parse({
        title: "Legacy",
        type: "publishable",
      })
    );
    // Simulate a key created before raw tokens were stored.
    await db.update(apiKey).set({ publicToken: null });
    const before = await db.select({ id: apiKey.id }).from(apiKey);

    const config = await resolveStorefrontConfig(db);
    expect(config.publishableKey).toBeNull();

    const after = await db.select({ id: apiKey.id }).from(apiKey);
    expect(after).toHaveLength(before.length);
  });

  test("prefers a readable key over a newer legacy key", async () => {
    const { db, storeId } = await seedStorefront();
    const readable = await createApiKeyForStore(
      db,
      storeId,
      "user_owner",
      createApiKeySchema.parse({ title: "Readable", type: "publishable" })
    );
    const legacy = await createApiKeyForStore(
      db,
      storeId,
      "user_owner",
      createApiKeySchema.parse({
        title: "Legacy",
        type: "publishable",
      })
    );
    await db
      .update(apiKey)
      .set({ publicToken: null })
      .where(eq(apiKey.id, legacy.id));
    await db
      .update(apiKey)
      .set({ createdAt: new Date(Date.now() - 60_000) })
      .where(eq(apiKey.id, readable.id));

    const config = await resolveStorefrontConfig(db);
    expect(config.publishableKey).toBe(readable.token);
  });

  test("binds a provisioned key to an enabled sales channel", async () => {
    const { db, storeId } = await seedStorefront();
    const { salesChannel } = await import(
      "../../packages/commerce-core/src/index.ts"
    );
    await db.insert(salesChannel).values([
      {
        id: "sc_disabled",
        storeId,
        name: "Disabled",
        isDisabled: true,
        createdAt: new Date(Date.now() - 120_000),
      },
      {
        id: "sc_active",
        storeId,
        name: "Active",
        isDisabled: false,
      },
    ] as never);

    const config = await resolveStorefrontConfig(db);
    const auth = await authenticatePublishableKey(
      db,
      config.publishableKey!
    );
    expect(auth.salesChannelIds).toEqual(["sc_active"]);
  });

  test("never returns a secret key as the publishable key", async () => {
    const { db, storeId } = await seedStorefront();

    await createApiKeyForStore(
      db,
      storeId,
      "user_owner",
      createApiKeySchema.parse({
        title: "Server key",
        type: "secret",
      })
    );
    const publishable = await createApiKeyForStore(
      db,
      storeId,
      "user_owner",
      createApiKeySchema.parse({ title: "Browser key", type: "publishable" })
    );

    const config = await resolveStorefrontConfig(db);
    expect(config.publishableKey).toBe(publishable.token);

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
    expect(config.publishableKey).toBeNull();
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
