import {
  inventoryItem,
  inventoryLevel,
  chunk,
  toInventoryItemDTO,
  CommerceError,
  newId,
  ID_PREFIX,
  isUniqueViolation,
  mergeMetadata,
  reservationItem,
  productVariantInventoryItem,
  toInventoryLevelDTO,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, ListParams } from "@edgecart/commerce-core";
import type { InventoryItemDTO, InventoryLevelDTO } from "@edgecart/contract";
import type {
  CreateInventoryItemInput,
  InventoryLevelInput,
  UpdateInventoryItemInput,
} from "@edgecart/api-schemas";
import { eq, isNull, or, like, and, inArray, count, asc, desc, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { loadLevelsByItemIds, assertLocations } from "./_shared";
import { getStockLocationById } from "./stock-locations";

export interface InventoryItemListResult {
  inventoryItems: InventoryItemDTO[];
  count: number;
}

// ---------------------------------------------------------------------------
// Inventory items
// ---------------------------------------------------------------------------

export async function listInventoryItemsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { locationId?: string } = {}
): Promise<InventoryItemListResult> {
  const conditions: SQL[] = [
    eq(inventoryItem.storeId, storeId),
    isNull(inventoryItem.deletedAt),
  ];

  if (params.q) {
    const pattern = `%${params.q}%`;
    const filter = or(
      like(inventoryItem.title, pattern),
      like(inventoryItem.sku, pattern)
    );
    if (filter) {
      conditions.push(filter);
    }
  }

  if (filters.locationId) {
    const atLocation = await db
      .select({ id: inventoryLevel.inventoryItemId })
      .from(inventoryLevel)
      .where(
        and(
          eq(inventoryLevel.storeId, storeId),
          eq(inventoryLevel.locationId, filters.locationId),
          isNull(inventoryLevel.deletedAt)
        )
      );

    if (atLocation.length === 0) {
      return { inventoryItems: [], count: 0 };
    }
    const groups = chunk(atLocation.map((row) => row.id)).map((part) =>
      inArray(inventoryItem.id, part)
    );
    const locationFilter = or(...groups);
    if (locationFilter) {
      conditions.push(locationFilter);
    }
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(inventoryItem)
    .where(where);

  const orderColumn =
    params.order?.field === "title"
      ? inventoryItem.title
      : params.order?.field === "sku"
        ? inventoryItem.sku
        : params.order?.field === "updated_at"
          ? inventoryItem.updatedAt
          : inventoryItem.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(inventoryItem)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const levels = await loadLevelsByItemIds(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  return {
    inventoryItems: rows.map((row) =>
      toInventoryItemDTO(row, levels.get(row.id) ?? [])
    ),
    count: Number(value),
  };
}

export async function getInventoryItemById(
  db: CommerceDatabase,
  storeId: string,
  itemId: string
): Promise<InventoryItemDTO> {
  const [row] = await db
    .select()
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
    throw new CommerceError("not_found", "Inventory item not found");
  }

  const levels = await loadLevelsByItemIds(db, storeId, [itemId]);
  return toInventoryItemDTO(row, levels.get(itemId) ?? []);
}

export async function createInventoryItemForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreateInventoryItemInput
): Promise<InventoryItemDTO> {
  if (input.levels.length > 0) {
    const locationIds = input.levels.map((level) => level.locationId);
    if (new Set(locationIds).size !== locationIds.length) {
      throw new CommerceError(
        "invalid_data",
        "location_levels must not contain duplicate location_id values"
      );
    }
    await assertLocations(db, storeId, locationIds);
  }

  const itemId = newId(ID_PREFIX.inventoryItem);

  try {
    const statements: BatchItem<"sqlite">[] = [
      db.insert(inventoryItem).values({
        id: itemId,
        storeId,
        sku: input.sku ?? null,
        originCountry: input.originCountry ?? null,
        hsCode: input.hsCode ?? null,
        midCode: input.midCode ?? null,
        material: input.material ?? null,
        unitOfMeasure: input.unitOfMeasure ?? null,
        weight: input.weight ?? null,
        length: input.length ?? null,
        height: input.height ?? null,
        width: input.width ?? null,
        requiresShipping: input.requiresShipping,
        description: input.description ?? null,
        title: input.title ?? null,
        thumbnail: input.thumbnail ?? null,
        metadata: input.metadata ?? null,
      }),
    ];

    for (const level of input.levels) {
      statements.push(
        db.insert(inventoryLevel).values({
          id: newId(ID_PREFIX.inventoryLevel),
          storeId,
          inventoryItemId: itemId,
          locationId: level.locationId,
          stockedQuantity: level.stockedQuantity ?? 0,
          incomingQuantity: level.incomingQuantity ?? 0,
        })
      );
    }

    const [firstStatement, ...restStatements] = statements;
    await db.batch([firstStatement, ...restStatements]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "An inventory item with this SKU already exists"
      );
    }
    throw error;
  }

  return await getInventoryItemById(db, storeId, itemId);
}

export async function updateInventoryItemForStore(
  db: CommerceDatabase,
  storeId: string,
  itemId: string,
  input: UpdateInventoryItemInput
): Promise<InventoryItemDTO> {
  const current = await getInventoryItemById(db, storeId, itemId);

  const set: Partial<typeof inventoryItem.$inferInsert> = {};
  if (input.sku !== undefined) set.sku = input.sku;
  if (input.originCountry !== undefined)
    set.originCountry = input.originCountry;
  if (input.hsCode !== undefined) set.hsCode = input.hsCode;
  if (input.midCode !== undefined) set.midCode = input.midCode;
  if (input.material !== undefined) set.material = input.material;
  if (input.unitOfMeasure !== undefined)
    set.unitOfMeasure = input.unitOfMeasure;
  if (input.weight !== undefined) set.weight = input.weight;
  if (input.length !== undefined) set.length = input.length;
  if (input.height !== undefined) set.height = input.height;
  if (input.width !== undefined) set.width = input.width;
  if (input.requiresShipping !== undefined)
    set.requiresShipping = input.requiresShipping;
  if (input.description !== undefined) set.description = input.description;
  if (input.title !== undefined) set.title = input.title;
  if (input.thumbnail !== undefined) set.thumbnail = input.thumbnail;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  if (Object.keys(set).length > 0) {
    try {
      await db
        .update(inventoryItem)
        .set(set)
        .where(
          and(
            eq(inventoryItem.id, itemId),
            eq(inventoryItem.storeId, storeId)
          )
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CommerceError(
          "duplicate_error",
          "An inventory item with this SKU already exists"
        );
      }
      throw error;
    }
  }

  return await getInventoryItemById(db, storeId, itemId);
}

export async function deleteInventoryItemForStore(
  db: CommerceDatabase,
  storeId: string,
  itemId: string
): Promise<string> {
  await getInventoryItemById(db, storeId, itemId);

  const [reservation] = await db
    .select({ id: reservationItem.id })
    .from(reservationItem)
    .where(
      and(
        eq(reservationItem.storeId, storeId),
        eq(reservationItem.inventoryItemId, itemId),
        isNull(reservationItem.deletedAt)
      )
    )
    .limit(1);

  if (reservation) {
    throw new CommerceError(
      "conflict",
      "Cannot delete an inventory item with active reservations"
    );
  }

  const now = new Date();

  await db.batch([
    db
      .delete(productVariantInventoryItem)
      .where(eq(productVariantInventoryItem.inventoryItemId, itemId)),
    db
      .update(inventoryLevel)
      .set({ deletedAt: now })
      .where(
        and(
          eq(inventoryLevel.inventoryItemId, itemId),
          isNull(inventoryLevel.deletedAt)
        )
      ),
    db
      .update(inventoryItem)
      .set({ deletedAt: now })
      .where(
        and(eq(inventoryItem.id, itemId), eq(inventoryItem.storeId, storeId))
      ),
  ]);

  return itemId;
}

// ---------------------------------------------------------------------------
// Inventory levels
// ---------------------------------------------------------------------------

export async function setInventoryLevelForItem(
  db: CommerceDatabase,
  storeId: string,
  itemId: string,
  input: InventoryLevelInput
): Promise<InventoryLevelDTO> {
  if (input.reservedQuantity !== undefined) {
    throw new CommerceError(
      "invalid_data",
      "reserved_quantity is managed by reservations and cannot be set directly"
    );
  }

  if (
    input.stockedQuantity === undefined &&
    input.incomingQuantity === undefined &&
    input.metadata === undefined
  ) {
    throw new CommerceError(
      "invalid_data",
      "Provide stocked_quantity, incoming_quantity or metadata"
    );
  }

  await getInventoryItemById(db, storeId, itemId);
  await assertLocations(db, storeId, [input.locationId]);

  const [existing] = await db
    .select()
    .from(inventoryLevel)
    .where(
      and(
        eq(inventoryLevel.storeId, storeId),
        eq(inventoryLevel.inventoryItemId, itemId),
        eq(inventoryLevel.locationId, input.locationId),
        isNull(inventoryLevel.deletedAt)
      )
    )
    .limit(1);

  if (existing) {
    if (
      input.stockedQuantity !== undefined &&
      input.stockedQuantity < existing.reservedQuantity
    ) {
      throw new CommerceError(
        "conflict",
        "stocked_quantity cannot be lower than reserved_quantity"
      );
    }

    const set: Partial<typeof inventoryLevel.$inferInsert> = {};
    if (input.stockedQuantity !== undefined)
      set.stockedQuantity = input.stockedQuantity;
    if (input.incomingQuantity !== undefined)
      set.incomingQuantity = input.incomingQuantity;
    if (input.metadata !== undefined) {
      set.metadata = mergeMetadata(existing.metadata, input.metadata);
    }

    await db
      .update(inventoryLevel)
      .set(set)
      .where(eq(inventoryLevel.id, existing.id));

    const [updated] = await db
      .select()
      .from(inventoryLevel)
      .where(eq(inventoryLevel.id, existing.id))
      .limit(1);

    return toInventoryLevelDTO(updated!);
  }

  const levelId = newId(ID_PREFIX.inventoryLevel);

  try {
    await db.insert(inventoryLevel).values({
      id: levelId,
      storeId,
      inventoryItemId: itemId,
      locationId: input.locationId,
      stockedQuantity: input.stockedQuantity ?? 0,
      incomingQuantity: input.incomingQuantity ?? 0,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "conflict",
        "An inventory level already exists for this item and location"
      );
    }
    throw error;
  }

  const [created] = await db
    .select()
    .from(inventoryLevel)
    .where(eq(inventoryLevel.id, levelId))
    .limit(1);

  return toInventoryLevelDTO(created!);
}

/**
 * Applies a relative stock change to one item/location level. The guards sit
 * in the UPDATE itself so concurrent adjustments cannot race the level below
 * zero or below its reservation between a read and a write. A zero-row update
 * is then classified so missing targets surface as `not_found` and only a
 * real stock violation surfaces as `conflict`.
 */
export async function adjustInventoryLevelForStore(
  db: CommerceDatabase,
  storeId: string,
  itemId: string,
  locationId: string,
  delta: number
): Promise<InventoryLevelDTO> {
  if (!Number.isInteger(delta) || delta === 0) {
    throw new CommerceError(
      "invalid_data",
      "delta must be a non-zero integer"
    );
  }

  const updated = await db
    .update(inventoryLevel)
    .set({ stockedQuantity: sql`${inventoryLevel.stockedQuantity} + ${delta}` })
    .where(
      and(
        eq(inventoryLevel.storeId, storeId),
        eq(inventoryLevel.inventoryItemId, itemId),
        eq(inventoryLevel.locationId, locationId),
        isNull(inventoryLevel.deletedAt),
        sql`${inventoryLevel.stockedQuantity} + ${delta} >= 0`,
        // The reservation floor only constrains decreases. A backorderable
        // level can hold reserved > stocked, so a positive adjustment must
        // still be allowed to replenish it.
        sql`(${delta} > 0 OR ${inventoryLevel.stockedQuantity} + ${delta} >= ${inventoryLevel.reservedQuantity})`
      )
    )
    .returning();

  if (updated.length > 0) {
    return toInventoryLevelDTO(updated[0]!);
  }

  // The guarded update changed nothing. Re-read each scoped target to say
  // which one is missing before blaming the stock level.
  await getInventoryItemById(db, storeId, itemId);
  await getStockLocationById(db, storeId, locationId);

  const [level] = await db
    .select()
    .from(inventoryLevel)
    .where(
      and(
        eq(inventoryLevel.storeId, storeId),
        eq(inventoryLevel.inventoryItemId, itemId),
        eq(inventoryLevel.locationId, locationId),
        isNull(inventoryLevel.deletedAt)
      )
    )
    .limit(1);

  if (!level) {
    throw new CommerceError("not_found", "Inventory level not found");
  }

  const nextStockedQuantity = level.stockedQuantity + delta;

  if (nextStockedQuantity < 0) {
    throw new CommerceError("conflict", "Stock cannot go below zero");
  }

  // Only a decrease can violate the reservation floor; a positive delta that
  // matched no row is a concurrent change or storage conflict, not a stock
  // policy violation.
  if (delta < 0 && nextStockedQuantity < level.reservedQuantity) {
    throw new CommerceError(
      "conflict",
      "Stock cannot go below reserved quantity"
    );
  }

  throw new CommerceError("conflict", "Stock could not be adjusted");
}
