import { beforeEach, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import {
  adjustInventoryLevelForStore,
  inventoryItem,
  inventoryLevel,
  stockLocation,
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

test("rejects an adjustment below zero", async () => {
  await expect(
    adjustInventoryLevelForStore(db, storeId, "inv_1", "loc_1", -99)
  ).rejects.toMatchObject({ type: "invalid_data", status: 400 });
  const row = await db
    .select()
    .from(inventoryLevel)
    .where(eq(inventoryLevel.id, "lvl_1"))
    .get();
  expect(row.stockedQuantity).toBe(5);
});
