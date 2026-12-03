import {
  inChunks,
  inventoryLevel,
  stockLocation,
  CommerceError,
  inventoryItem,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, InventoryLevelRow } from "@edgecart/commerce-core";
import { and, eq, inArray, isNull } from "drizzle-orm";

export async function loadLevelsByItemIds(
  db: CommerceDatabase,
  storeId: string,
  itemIds: string[]
): Promise<Map<string, InventoryLevelRow[]>> {
  const result = new Map<string, InventoryLevelRow[]>();
  if (itemIds.length === 0) {
    return result;
  }

  const rows = await inChunks(itemIds, (part) =>
    db
      .select()
      .from(inventoryLevel)
      .where(
        and(
          eq(inventoryLevel.storeId, storeId),
          inArray(inventoryLevel.inventoryItemId, part),
          isNull(inventoryLevel.deletedAt)
        )
      )
  );

  for (const row of rows) {
    const list = result.get(row.inventoryItemId) ?? [];
    list.push(row);
    result.set(row.inventoryItemId, list);
  }

  return result;
}

export async function assertLocations(
  db: CommerceDatabase,
  storeId: string,
  locationIds: string[]
): Promise<void> {
  const ids = Array.from(new Set(locationIds));
  if (ids.length === 0) return;

  const rows = await inChunks(ids, (part) =>
    db
      .select({ id: stockLocation.id })
      .from(stockLocation)
      .where(
        and(
          eq(stockLocation.storeId, storeId),
          inArray(stockLocation.id, part),
          isNull(stockLocation.deletedAt)
        )
      )
  );

  if (rows.length !== ids.length) {
    throw new CommerceError("invalid_data", "Unknown stock location");
  }
}

export async function assertInventoryItem(
  db: CommerceDatabase,
  storeId: string,
  itemId: string
): Promise<void> {
  const [row] = await db
    .select({ id: inventoryItem.id })
    .from(inventoryItem)
    .where(
      and(
        eq(inventoryItem.id, itemId),
        eq(inventoryItem.storeId, storeId),
        isNull(inventoryItem.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("invalid_data", "Unknown inventory item");
  }
}

export function parseQuantity<
  T extends object,
  K extends keyof T & string,
>(body: T, field: K, required: boolean, minimum = 0): number | undefined {
  const value = body[field];
  if (value === undefined || value === null) {
    if (required) {
      throw new CommerceError("invalid_data", `${field} is required`);
    }
    return undefined;
  }
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < minimum
  ) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be an integer >= ${minimum}`
    );
  }
  return value;
}
