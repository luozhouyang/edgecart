import { beforeEach, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import app from "../../apps/edgecart/src/server/app.ts";
import {
  adjustInventoryLevelForStore,
  inventoryItem,
  inventoryLevel,
  listVariantsForInventoryItemForStore,
  productVariant,
  productVariantInventoryItem,
  stockLocation,
  store,
} from "../../packages/commerce/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

let db: any;
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  await db
    .insert(stockLocation)
    .values({ id: "loc_1", storeId, name: "Main" } as never);
  await db
    .insert(inventoryItem)
    .values({
      id: "inv_1",
      storeId,
      sku: "SKU-1",
      requiresShipping: true,
    } as never);
  await db
    .insert(inventoryLevel)
    .values({
      id: "lvl_1",
      storeId,
      inventoryItemId: "inv_1",
      locationId: "loc_1",
      stockedQuantity: 5,
    } as never);
});

test("adds and removes stock with relative deltas", async () => {
  expect(
    (await adjustInventoryLevelForStore(db, storeId, "inv_1", "loc_1", 3))
      .stockedQuantity
  ).toBe(8);
  expect(
    (await adjustInventoryLevelForStore(db, storeId, "inv_1", "loc_1", -2))
      .stockedQuantity
  ).toBe(6);
});

test("replenishes a backordered level without tripping the reservation floor", async () => {
  await db
    .update(inventoryLevel)
    .set({ stockedQuantity: 0, reservedQuantity: 6 })
    .where(eq(inventoryLevel.id, "lvl_1"));

  const first = await adjustInventoryLevelForStore(
    db,
    storeId,
    "inv_1",
    "loc_1",
    3
  );
  expect(first.stockedQuantity).toBe(3);
  expect(first.reservedQuantity).toBe(6);

  const second = await adjustInventoryLevelForStore(
    db,
    storeId,
    "inv_1",
    "loc_1",
    3
  );
  expect(second.stockedQuantity).toBe(6);
  expect(second.reservedQuantity).toBe(6);
});

test("rejects an adjustment below zero", async () => {
  await expect(
    adjustInventoryLevelForStore(db, storeId, "inv_1", "loc_1", -99)
  ).rejects.toMatchObject({
    type: "conflict",
    status: 409,
    message: "Stock cannot go below zero",
  });
  const row = await db
    .select()
    .from(inventoryLevel)
    .where(eq(inventoryLevel.id, "lvl_1"))
    .get();
  expect(row.stockedQuantity).toBe(5);
});

test("rejects an adjustment below the reserved quantity", async () => {
  await db
    .update(inventoryLevel)
    .set({ reservedQuantity: 4 })
    .where(eq(inventoryLevel.id, "lvl_1"));

  await expect(
    adjustInventoryLevelForStore(db, storeId, "inv_1", "loc_1", -2)
  ).rejects.toMatchObject({
    type: "conflict",
    status: 409,
    message: "Stock cannot go below reserved quantity",
  });

  const row = await db
    .select()
    .from(inventoryLevel)
    .where(eq(inventoryLevel.id, "lvl_1"))
    .get();
  expect(row.stockedQuantity).toBe(5);
  expect(row.reservedQuantity).toBe(4);
});

test("lists linked variants with product titles and SKUs", async () => {
  await db
    .update(productVariant)
    .set({ sku: "VAR-1" })
    .where(eq(productVariant.id, "var_test"));
  await db.insert(productVariantInventoryItem).values({
    variantId: "var_test",
    inventoryItemId: "inv_1",
    requiredQuantity: 2,
  } as never);

  await expect(
    listVariantsForInventoryItemForStore(db, storeId, "inv_1")
  ).resolves.toEqual([
    {
      variantId: "var_test",
      productId: "prod_test",
      productTitle: "Test product",
      variantTitle: "Default",
      sku: "VAR-1",
      requiredQuantity: 2,
    },
  ]);
});

test("returns an empty list for an inventory item without variant links", async () => {
  expect(
    await listVariantsForInventoryItemForStore(db, storeId, "inv_1")
  ).toEqual([]);
});

test("returns not_found for a cross-store inventory item", async () => {
  await db
    .insert(store)
    .values({ id: "str_other", name: "Other store", handle: "other-store" } as never);
  await db.insert(inventoryItem).values({
    id: "inv_other",
    storeId: "str_other",
    sku: "SKU-OTHER",
    requiresShipping: true,
  } as never);

  await expect(
    listVariantsForInventoryItemForStore(db, storeId, "inv_other")
  ).rejects.toMatchObject({
    type: "not_found",
    status: 404,
    message: "Inventory item not found",
  });
});

test("serves linked variants over HTTP and 404s a cross-store item", async () => {
  await db
    .update(productVariant)
    .set({ sku: "VAR-1" })
    .where(eq(productVariant.id, "var_test"));
  await db.insert(productVariantInventoryItem).values({
    variantId: "var_test",
    inventoryItemId: "inv_1",
    requiredQuantity: 1,
  } as never);
  await db
    .insert(store)
    .values({ id: "str_other", name: "Other store", handle: "other-store" } as never);
  await db.insert(inventoryItem).values({
    id: "inv_other",
    storeId: "str_other",
    sku: "SKU-OTHER",
    requiresShipping: true,
  } as never);

  const cookie = await signUpAndSignIn("inventory-owner@example.com");
  await addStoreMember(storeId, "inventory-owner@example.com", "owner");

  const response = await app.request(
    "http://localhost/api/inventory-items/inv_1/variants",
    { headers: { cookie, "x-store-id": storeId } },
    env
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    variants: [
      {
        variantId: "var_test",
        productId: "prod_test",
        productTitle: "Test product",
        variantTitle: "Default",
        sku: "VAR-1",
        requiredQuantity: 1,
      },
    ],
  });

  const crossStore = await app.request(
    "http://localhost/api/inventory-items/inv_other/variants",
    { headers: { cookie, "x-store-id": storeId } },
    env
  );
  expect(crossStore.status).toBe(404);
  expect(((await crossStore.json()) as { type: string }).type).toBe(
    "not_found"
  );
});

test("returns not_found for missing or cross-store targets", async () => {
  await db
    .insert(stockLocation)
    .values({ id: "loc_2", storeId, name: "Secondary" } as never);
  await db
    .insert(store)
    .values({ id: "str_other", name: "Other store", handle: "other-store" } as never);
  await db
    .insert(inventoryItem)
    .values({
      id: "inv_other",
      storeId: "str_other",
      sku: "SKU-OTHER",
      requiresShipping: true,
    } as never);

  await expect(
    adjustInventoryLevelForStore(db, storeId, "inv_missing", "loc_1", 1)
  ).rejects.toMatchObject({ type: "not_found" });

  await expect(
    adjustInventoryLevelForStore(db, storeId, "inv_1", "loc_missing", 1)
  ).rejects.toMatchObject({ type: "not_found" });

  await expect(
    adjustInventoryLevelForStore(db, storeId, "inv_other", "loc_1", 1)
  ).rejects.toMatchObject({ type: "not_found" });

  await expect(
    adjustInventoryLevelForStore(db, storeId, "inv_1", "loc_2", 1)
  ).rejects.toMatchObject({ type: "not_found" });
});
