import { beforeEach, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import {
  adjustInventoryLevelForStore,
  inventoryItem,
  inventoryLevel,
  stockLocation,
  store,
} from "../../packages/commerce/src/index.ts";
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
