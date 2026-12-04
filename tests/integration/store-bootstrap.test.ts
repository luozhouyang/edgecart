import { beforeEach, describe, expect, test } from "vitest";

import { eq } from "drizzle-orm";

import {
  createStoreForUser,
  currency,
  resolveStorefrontConfig,
  store,
  storeCurrency,
  storeLocale,
  storeMember,
} from "../../packages/commerce/src/index.ts";
import { createStoreSchema } from "../../packages/api-schemas/src/index.ts";
import { ensureDeploymentStoreForUser } from "../../apps/edgecart/src/server/store-bootstrap.ts";
import { resetDatabase, testDb } from "./helpers";

beforeEach(async () => {
  await resetDatabase();
  // Store creation validates the currency against this table.
  await testDb().insert(currency).values({
    code: "usd",
    symbol: "$",
    symbolNative: "$",
    name: "US Dollar",
    decimalDigits: 2,
  });
});

describe("ensureDeploymentStoreForUser", () => {
  test("creates the deployment store on the first admin visit", async () => {
    const db = testDb();

    const result = await ensureDeploymentStoreForUser(db, "user_first");

    expect(result.created).toBe(true);
    expect(result.role).toBe("owner");
    expect(result.store.name).toBe("My Store");
    expect(result.store.handle).toBe("my-store");

    const members = await db
      .select()
      .from(storeMember)
      .where(eq(storeMember.storeId, result.store.id));
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({
      userId: "user_first",
      role: "owner",
    });

    const currencies = await db
      .select()
      .from(storeCurrency)
      .where(eq(storeCurrency.storeId, result.store.id));
    expect(currencies.map((row) => row.currencyCode)).toEqual(["usd"]);

    const locales = await db
      .select()
      .from(storeLocale)
      .where(eq(storeLocale.storeId, result.store.id));
    expect(locales.map((row) => row.localeCode)).toEqual(["en-US"]);
  });

  test("is idempotent after the store exists", async () => {
    const db = testDb();

    const first = await ensureDeploymentStoreForUser(db, "user_first");
    const second = await ensureDeploymentStoreForUser(db, "user_first");

    expect(second.created).toBe(false);
    expect(second.store.id).toBe(first.store.id);
    expect(second.role).toBe("owner");

    const stores = await db.select({ id: store.id }).from(store);
    expect(stores).toHaveLength(1);
  });

  test("returns the existing store to a member", async () => {
    const db = testDb();
    const created = await createStoreForUser(
      db,
      "user_owner",
      createStoreSchema.parse({
        name: "Existing",
        handle: "existing",
      })
    );

    const result = await ensureDeploymentStoreForUser(db, "user_owner");

    expect(result.created).toBe(false);
    expect(result.store.id).toBe(created.id);
    expect(result.role).toBe("owner");

    const stores = await db.select({ id: store.id }).from(store);
    expect(stores).toHaveLength(1);
  });

  test("rejects a signed-in user who is not a store member", async () => {
    const db = testDb();
    await createStoreForUser(
      db,
      "user_owner",
      createStoreSchema.parse({
        name: "Existing",
        handle: "existing",
      })
    );

    await expect(
      ensureDeploymentStoreForUser(db, "user_other")
    ).rejects.toMatchObject({
      type: "not_allowed",
      code: "store_membership_required",
    });

    const stores = await db.select({ id: store.id }).from(store);
    expect(stores).toHaveLength(1);
  });

  test("returns the oldest store and keeps storefront selection separate", async () => {
    const db = testDb();
    const older = await createStoreForUser(
      db,
      "user_owner",
      createStoreSchema.parse({
        name: "Older",
        handle: "older",
      })
    );
    const newer = await createStoreForUser(
      db,
      "user_owner",
      createStoreSchema.parse({
        name: "Newer",
        handle: "newer",
      })
    );

    await db
      .update(store)
      .set({ createdAt: new Date("2026-01-01T00:00:00Z") })
      .where(eq(store.id, older.id));
    await db
      .update(store)
      .set({ createdAt: new Date("2026-02-01T00:00:00Z") })
      .where(eq(store.id, newer.id));

    const admin = await ensureDeploymentStoreForUser(db, "user_owner");
    expect(admin.store.id).toBe(older.id);

    const storefront = await resolveStorefrontConfig(db);
    expect(storefront.store.id).toBe(older.id);

    // An inactive deployment store is still manageable in the admin, while
    // the storefront moves on to the next active store.
    await db
      .update(store)
      .set({ status: "inactive" })
      .where(eq(store.id, older.id));

    const adminInactive = await ensureDeploymentStoreForUser(
      db,
      "user_owner"
    );
    expect(adminInactive.store.id).toBe(older.id);

    const storefrontActive = await resolveStorefrontConfig(db);
    expect(storefrontActive.store.id).toBe(newer.id);
  });
});
