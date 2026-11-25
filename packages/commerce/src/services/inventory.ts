import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  like,
  or,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { chunk, inChunks } from "../common/chunks";
import { CommerceError, isUniqueViolation } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import { mergeMetadata, type Metadata } from "../common/metadata";
import type { ListParams } from "../common/pagination";
import {
  expectObject,
  optionalBoolean,
  optionalMetadata,
  optionalNumber,
  optionalString,
  requiredString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import {
  toInventoryItemDTO,
  toInventoryLevelDTO,
  toReservationItemDTO,
  toStockLocationDTO,
  type InventoryItemDTO,
  type InventoryLevelDTO,
  type InventoryLevelRow,
  type ProductVariantInventoryItemDTO,
  type ReservationItemDTO,
  type StockLocationAddressRow,
  type StockLocationDTO,
} from "../dto/inventory";
import { productVariant } from "../schema/catalog";
import {
  inventoryItem,
  inventoryLevel,
  productVariantInventoryItem,
  reservationItem,
  stockLocation,
  stockLocationAddress,
} from "../schema/inventory";

export interface StockLocationListResult {
  stockLocations: StockLocationDTO[];
  count: number;
}

export interface InventoryItemListResult {
  inventoryItems: InventoryItemDTO[];
  count: number;
}

export interface ReservationListResult {
  reservations: ReservationItemDTO[];
  count: number;
}

// ---------------------------------------------------------------------------
// Stock locations
// ---------------------------------------------------------------------------

export async function listStockLocationsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams
): Promise<StockLocationListResult> {
  const conditions: SQL[] = [
    eq(stockLocation.storeId, storeId),
    isNull(stockLocation.deletedAt),
  ];

  if (params.q) {
    conditions.push(like(stockLocation.name, `%${params.q}%`));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(stockLocation)
    .where(where);

  const orderColumn =
    params.order?.field === "name"
      ? stockLocation.name
      : params.order?.field === "updated_at"
        ? stockLocation.updatedAt
        : stockLocation.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(stockLocation)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const addresses = await loadAddresses(
    db,
    storeId,
    rows.map((row) => row.addressId).filter((id): id is string => Boolean(id))
  );

  return {
    stockLocations: rows.map((row) =>
      toStockLocationDTO(
        row,
        row.addressId ? addresses.get(row.addressId) ?? null : null
      )
    ),
    count: Number(value),
  };
}

export async function getStockLocationById(
  db: CommerceDatabase,
  storeId: string,
  locationId: string
): Promise<StockLocationDTO> {
  const [row] = await db
    .select()
    .from(stockLocation)
    .where(
      and(
        eq(stockLocation.id, locationId),
        eq(stockLocation.storeId, storeId),
        isNull(stockLocation.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Stock location not found");
  }

  const [address] = row.addressId
    ? await db
        .select()
        .from(stockLocationAddress)
        .where(eq(stockLocationAddress.id, row.addressId))
        .limit(1)
    : [];

  return toStockLocationDTO(row, address ?? null);
}

export async function createStockLocationForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<StockLocationDTO> {
  const input = parseCreateStockLocationInput(body);
  const locationId = newId(ID_PREFIX.stockLocation);
  const addressId = input.address
    ? newId(ID_PREFIX.stockLocationAddress)
    : undefined;

  const statements: unknown[] = [];

  if (input.address && addressId) {
    statements.push(
      db.insert(stockLocationAddress).values({
        id: addressId,
        storeId,
        company: input.address.company ?? null,
        address1: input.address.address1 ?? null,
        address2: input.address.address2 ?? null,
        city: input.address.city ?? null,
        countryCode: input.address.countryCode ?? null,
        province: input.address.province ?? null,
        postalCode: input.address.postalCode ?? null,
        phone: input.address.phone ?? null,
      })
    );
  }

  statements.push(
    db.insert(stockLocation).values({
      id: locationId,
      storeId,
      name: input.name,
      addressId: addressId ?? null,
      metadata: input.metadata ?? null,
    })
  );

  await db.batch(statements as never);

  return await getStockLocationById(db, storeId, locationId);
}

export async function updateStockLocationForStore(
  db: CommerceDatabase,
  storeId: string,
  locationId: string,
  body: unknown
): Promise<StockLocationDTO> {
  const current = await getStockLocationById(db, storeId, locationId);
  const input = parseUpdateStockLocationInput(body);

  const set: Record<string, unknown> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  const statements: unknown[] = [];
  let nextAddressId: string | null | undefined;

  if (input.address === null) {
    nextAddressId = null;
  } else if (input.address !== undefined) {
    if (current.address_id) {
      statements.push(
        db
          .update(stockLocationAddress)
          .set(input.address as never)
          .where(
            and(
              eq(stockLocationAddress.id, current.address_id),
              eq(stockLocationAddress.storeId, storeId)
            )
          )
      );
    } else {
      nextAddressId = newId(ID_PREFIX.stockLocationAddress);
      statements.push(
        db.insert(stockLocationAddress).values({
          id: nextAddressId,
          storeId,
          ...(input.address as object),
        } as never)
      );
    }
  }

  if (nextAddressId !== undefined) {
    set.addressId = nextAddressId;
  }

  if (Object.keys(set).length > 0) {
    statements.push(
      db
        .update(stockLocation)
        .set(set as never)
        .where(
          and(
            eq(stockLocation.id, locationId),
            eq(stockLocation.storeId, storeId)
          )
        )
    );
  }

  if (statements.length > 0) {
    await db.batch(statements as never);
  }

  return await getStockLocationById(db, storeId, locationId);
}

export async function deleteStockLocationForStore(
  db: CommerceDatabase,
  storeId: string,
  locationId: string
): Promise<string> {
  await getStockLocationById(db, storeId, locationId);

  const [level] = await db
    .select({ id: inventoryLevel.id })
    .from(inventoryLevel)
    .where(
      and(
        eq(inventoryLevel.storeId, storeId),
        eq(inventoryLevel.locationId, locationId),
        isNull(inventoryLevel.deletedAt)
      )
    )
    .limit(1);

  if (level) {
    throw new CommerceError(
      "conflict",
      "Cannot delete a stock location that has inventory levels"
    );
  }

  const [reservation] = await db
    .select({ id: reservationItem.id })
    .from(reservationItem)
    .where(
      and(
        eq(reservationItem.storeId, storeId),
        eq(reservationItem.locationId, locationId),
        isNull(reservationItem.deletedAt)
      )
    )
    .limit(1);

  if (reservation) {
    throw new CommerceError(
      "conflict",
      "Cannot delete a stock location with active reservations"
    );
  }

  await db
    .update(stockLocation)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(stockLocation.id, locationId),
        eq(stockLocation.storeId, storeId)
      )
    );

  return locationId;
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
  body: unknown
): Promise<InventoryItemDTO> {
  const input = parseCreateInventoryItemInput(body);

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
    const statements: unknown[] = [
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

    await db.batch(statements as never);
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
  body: unknown
): Promise<InventoryItemDTO> {
  const current = await getInventoryItemById(db, storeId, itemId);
  const input = parseUpdateInventoryItemInput(body);

  const set: Record<string, unknown> = {};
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
        .set(set as never)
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
  ] as never);

  return itemId;
}

// ---------------------------------------------------------------------------
// Inventory levels
// ---------------------------------------------------------------------------

export async function setInventoryLevelForItem(
  db: CommerceDatabase,
  storeId: string,
  itemId: string,
  body: unknown
): Promise<InventoryLevelDTO> {
  const input = parseInventoryLevelInput(body);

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

    const set: Record<string, unknown> = {};
    if (input.stockedQuantity !== undefined)
      set.stockedQuantity = input.stockedQuantity;
    if (input.incomingQuantity !== undefined)
      set.incomingQuantity = input.incomingQuantity;
    if (input.metadata !== undefined) {
      set.metadata = mergeMetadata(existing.metadata, input.metadata);
    }

    await db
      .update(inventoryLevel)
      .set(set as never)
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

// ---------------------------------------------------------------------------
// Reservations
// ---------------------------------------------------------------------------

export async function listReservationsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { inventoryItemId?: string; locationId?: string } = {}
): Promise<ReservationListResult> {
  const conditions: SQL[] = [
    eq(reservationItem.storeId, storeId),
    isNull(reservationItem.deletedAt),
  ];

  if (filters.inventoryItemId) {
    conditions.push(
      eq(reservationItem.inventoryItemId, filters.inventoryItemId)
    );
  }
  if (filters.locationId) {
    conditions.push(eq(reservationItem.locationId, filters.locationId));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(reservationItem)
    .where(where);

  const orderColumn =
    params.order?.field === "updated_at"
      ? reservationItem.updatedAt
      : reservationItem.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(reservationItem)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  return {
    reservations: rows.map(toReservationItemDTO),
    count: Number(value),
  };
}

export async function getReservationById(
  db: CommerceDatabase,
  storeId: string,
  reservationId: string
): Promise<ReservationItemDTO> {
  const [row] = await db
    .select()
    .from(reservationItem)
    .where(
      and(
        eq(reservationItem.id, reservationId),
        eq(reservationItem.storeId, storeId),
        isNull(reservationItem.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Reservation not found");
  }

  return toReservationItemDTO(row);
}

export async function createReservationForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown,
  createdBy?: string
): Promise<ReservationItemDTO> {
  const input = parseCreateReservationInput(body, createdBy);

  await assertInventoryItem(db, storeId, input.inventoryItemId);
  await assertLocations(db, storeId, [input.locationId]);

  const [level] = await db
    .select()
    .from(inventoryLevel)
    .where(
      and(
        eq(inventoryLevel.storeId, storeId),
        eq(inventoryLevel.inventoryItemId, input.inventoryItemId),
        eq(inventoryLevel.locationId, input.locationId),
        isNull(inventoryLevel.deletedAt)
      )
    )
    .limit(1);

  if (!level) {
    throw new CommerceError(
      "invalid_data",
      "No inventory level exists for this item and location"
    );
  }

  if (!input.allowBackorder) {
    const available = level.stockedQuantity - level.reservedQuantity;
    if (available < input.quantity) {
      throw new CommerceError(
        "conflict",
        `Insufficient stock: requested ${input.quantity}, available ${available}`
      );
    }
  }

  const reservationId = newId(ID_PREFIX.reservationItem);

  try {
    await db.insert(reservationItem).values({
      id: reservationId,
      storeId,
      inventoryItemId: input.inventoryItemId,
      lineItemId: input.lineItemId ?? null,
      locationId: input.locationId,
      quantity: input.quantity,
      allowBackorder: input.allowBackorder,
      rawQuantity: input.rawQuantity ?? null,
      externalId: input.externalId ?? null,
      description: input.description ?? null,
      createdBy: input.createdBy ?? null,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    if (isInsufficientStock(error)) {
      throw new CommerceError("conflict", "Insufficient stock");
    }
    throw error;
  }

  return await getReservationById(db, storeId, reservationId);
}

export async function deleteReservationForStore(
  db: CommerceDatabase,
  storeId: string,
  reservationId: string
): Promise<string> {
  await getReservationById(db, storeId, reservationId);

  await db
    .update(reservationItem)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(reservationItem.id, reservationId),
        eq(reservationItem.storeId, storeId)
      )
    );

  return reservationId;
}

// ---------------------------------------------------------------------------
// Variant <-> inventory item links
// ---------------------------------------------------------------------------

export async function linkVariantInventoryItem(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  variantId: string,
  body: unknown
): Promise<ProductVariantInventoryItemDTO> {
  const input = parseVariantInventoryLinkInput(body);

  const [variant] = await db
    .select({ id: productVariant.id })
    .from(productVariant)
    .where(
      and(
        eq(productVariant.id, variantId),
        eq(productVariant.storeId, storeId),
        eq(productVariant.productId, productId),
        isNull(productVariant.deletedAt)
      )
    )
    .limit(1);

  if (!variant) {
    throw new CommerceError("not_found", "Variant not found");
  }

  await assertInventoryItem(db, storeId, input.inventoryItemId);

  const [existing] = await db
    .select()
    .from(productVariantInventoryItem)
    .where(
      and(
        eq(productVariantInventoryItem.variantId, variantId),
        eq(
          productVariantInventoryItem.inventoryItemId,
          input.inventoryItemId
        )
      )
    )
    .limit(1);

  if (existing) {
    await db
      .update(productVariantInventoryItem)
      .set({ requiredQuantity: input.requiredQuantity })
      .where(
        and(
          eq(productVariantInventoryItem.variantId, variantId),
          eq(
            productVariantInventoryItem.inventoryItemId,
            input.inventoryItemId
          )
        )
      );
  } else {
    await db.insert(productVariantInventoryItem).values({
      variantId,
      inventoryItemId: input.inventoryItemId,
      requiredQuantity: input.requiredQuantity,
    });
  }

  const items = await loadInventoryItemsByIds(db, storeId, [
    input.inventoryItemId,
  ]);

  return {
    variant_id: variantId,
    inventory_item_id: input.inventoryItemId,
    required_quantity: input.requiredQuantity,
    inventory_item: items.get(input.inventoryItemId) ?? null,
  };
}

export async function unlinkVariantInventoryItem(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  variantId: string,
  inventoryItemId: string
): Promise<string> {
  const [variant] = await db
    .select({ id: productVariant.id })
    .from(productVariant)
    .where(
      and(
        eq(productVariant.id, variantId),
        eq(productVariant.storeId, storeId),
        eq(productVariant.productId, productId),
        isNull(productVariant.deletedAt)
      )
    )
    .limit(1);

  if (!variant) {
    throw new CommerceError("not_found", "Variant not found");
  }

  const [link] = await db
    .select()
    .from(productVariantInventoryItem)
    .where(
      and(
        eq(productVariantInventoryItem.variantId, variantId),
        eq(productVariantInventoryItem.inventoryItemId, inventoryItemId)
      )
    )
    .limit(1);

  if (!link) {
    throw new CommerceError("not_found", "Inventory item link not found");
  }

  await db
    .delete(productVariantInventoryItem)
    .where(
      and(
        eq(productVariantInventoryItem.variantId, variantId),
        eq(productVariantInventoryItem.inventoryItemId, inventoryItemId)
      )
    );

  return inventoryItemId;
}

/**
 * Batch helper used by the catalog DTO loader.
 */
export async function loadVariantInventoryItems(
  db: CommerceDatabase,
  storeId: string,
  variantIds: string[]
): Promise<Map<string, ProductVariantInventoryItemDTO[]>> {
  const result = new Map<string, ProductVariantInventoryItemDTO[]>();
  if (variantIds.length === 0) {
    return result;
  }

  const links = await inChunks(variantIds, (part) =>
    db
      .select()
      .from(productVariantInventoryItem)
      .where(inArray(productVariantInventoryItem.variantId, part))
  );

  if (links.length === 0) {
    return result;
  }

  const items = await loadInventoryItemsByIds(
    db,
    storeId,
    Array.from(new Set(links.map((link) => link.inventoryItemId)))
  );

  for (const link of links) {
    const list = result.get(link.variantId) ?? [];
    list.push({
      variant_id: link.variantId,
      inventory_item_id: link.inventoryItemId,
      required_quantity: link.requiredQuantity,
      inventory_item: items.get(link.inventoryItemId) ?? null,
    });
    result.set(link.variantId, list);
  }

  return result;
}

async function loadInventoryItemsByIds(
  db: CommerceDatabase,
  storeId: string,
  itemIds: string[]
): Promise<Map<string, InventoryItemDTO>> {
  const result = new Map<string, InventoryItemDTO>();
  if (itemIds.length === 0) {
    return result;
  }

  const rows = await inChunks(itemIds, (part) =>
    db
      .select()
      .from(inventoryItem)
      .where(
        and(
          eq(inventoryItem.storeId, storeId),
          inArray(inventoryItem.id, part),
          isNull(inventoryItem.deletedAt)
        )
      )
  );

  const levels = await loadLevelsByItemIds(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  for (const row of rows) {
    result.set(
      row.id,
      toInventoryItemDTO(row, levels.get(row.id) ?? [])
    );
  }

  return result;
}

async function loadLevelsByItemIds(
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

async function loadAddresses(
  db: CommerceDatabase,
  storeId: string,
  addressIds: string[]
): Promise<Map<string, StockLocationAddressRow>> {
  const result = new Map<string, StockLocationAddressRow>();
  if (addressIds.length === 0) {
    return result;
  }

  const rows = await inChunks(addressIds, (part) =>
    db
      .select()
      .from(stockLocationAddress)
      .where(
        and(
          eq(stockLocationAddress.storeId, storeId),
          inArray(stockLocationAddress.id, part)
        )
      )
  );

  for (const row of rows) {
    result.set(row.id, row);
  }

  return result;
}

async function assertLocations(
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

async function assertInventoryItem(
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

function isInsufficientStock(error: unknown): boolean {
  const message = String(
    (error as { message?: string; cause?: { message?: string } })?.message ??
      (error as { cause?: { message?: string } })?.cause?.message ??
      ""
  );
  return /insufficient_stock/i.test(message);
}

// ---------------------------------------------------------------------------
// parsers
// ---------------------------------------------------------------------------

interface AddressInput {
  company?: string;
  address1?: string;
  address2?: string;
  city?: string;
  countryCode?: string;
  province?: string;
  postalCode?: string;
  phone?: string;
}

interface CreateStockLocationInput {
  name: string;
  address?: AddressInput;
  metadata?: Metadata;
}

interface UpdateStockLocationInput {
  name?: string;
  address?: AddressInput | null;
  metadata?: Metadata;
}

interface CreateInventoryItemInput {
  sku?: string;
  originCountry?: string;
  hsCode?: string;
  midCode?: string;
  material?: string;
  unitOfMeasure?: string;
  weight?: number;
  length?: number;
  height?: number;
  width?: number;
  requiresShipping: boolean;
  description?: string;
  title?: string;
  thumbnail?: string;
  metadata?: Metadata;
  levels: {
    locationId: string;
    stockedQuantity?: number;
    incomingQuantity?: number;
  }[];
}

interface UpdateInventoryItemInput {
  sku?: string | null;
  originCountry?: string | null;
  hsCode?: string | null;
  midCode?: string | null;
  material?: string | null;
  unitOfMeasure?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  requiresShipping?: boolean;
  description?: string | null;
  title?: string | null;
  thumbnail?: string | null;
  metadata?: Metadata;
}

interface InventoryLevelInput {
  locationId: string;
  stockedQuantity?: number;
  reservedQuantity?: number;
  incomingQuantity?: number;
  metadata?: Metadata;
}

interface CreateReservationInput {
  inventoryItemId: string;
  locationId: string;
  quantity: number;
  lineItemId?: string;
  allowBackorder: boolean;
  rawQuantity?: Record<string, unknown>;
  externalId?: string;
  description?: string;
  createdBy?: string;
  metadata?: Metadata;
}

interface VariantInventoryLinkInput {
  inventoryItemId: string;
  requiredQuantity: number;
}

function parseCreateStockLocationInput(
  input: unknown
): CreateStockLocationInput {
  const body = expectObject(input);
  const name = requiredString(body, "name", { maxLength: 200 });
  const address = parseAddress(body.address);
  const metadata = optionalMetadata(body);

  return {
    name,
    ...(address !== undefined ? { address } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseUpdateStockLocationInput(
  input: unknown
): UpdateStockLocationInput {
  const body = expectObject(input);
  const result: UpdateStockLocationInput = {};

  const name = optionalString(body, "name", { maxLength: 200 });
  if (name !== undefined) {
    if (name === "") {
      throw new CommerceError(
        "invalid_data",
        "name must be a non-empty string"
      );
    }
    result.name = name;
  }

  if (body.address !== undefined) {
    result.address = body.address === null ? null : parseAddress(body.address) ?? {};
  }

  if (body.metadata !== undefined) {
    const metadata = optionalMetadata(body);
    if (metadata !== undefined) result.metadata = metadata;
  }

  return result;
}

function parseAddress(value: unknown): AddressInput | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const body = expectObject(value, "address");
  const hash: AddressInput = {};

  const mappings: [keyof AddressInput, string, number | undefined][] = [
    ["company", "company", 200],
    ["address1", "address_1", 500],
    ["address2", "address_2", 500],
    ["city", "city", 100],
    ["countryCode", "country_code", 2],
    ["province", "province", 100],
    ["postalCode", "postal_code", 32],
    ["phone", "phone", 32],
  ];

  for (const [key, field, maxLength] of mappings) {
    const value = optionalString(body, field, { maxLength });
    if (value !== undefined && value !== "") {
      hash[key] = key === "countryCode" ? value.toUpperCase() : value;
    }
  }

  return hash;
}

function parseCreateInventoryItemInput(
  input: unknown
): CreateInventoryItemInput {
  const body = expectObject(input);
  const title = optionalString(body, "title", { maxLength: 200 });
  const sku = optionalString(body, "sku", { maxLength: 100 });
  const description = optionalString(body, "description");
  const thumbnail = optionalString(body, "thumbnail", { maxLength: 500 });
  const originCountry = optionalString(body, "origin_country", {
    maxLength: 2,
  });
  const hsCode = optionalString(body, "hs_code", { maxLength: 32 });
  const midCode = optionalString(body, "mid_code", { maxLength: 32 });
  const material = optionalString(body, "material", { maxLength: 100 });
  const unitOfMeasure = optionalString(body, "unit_of_measure", {
    maxLength: 32,
  });
  const metadata = optionalMetadata(body);

  const levels = parseLevelsInput(body.location_levels);

  return {
    ...(sku !== undefined ? { sku } : {}),
    ...(originCountry !== undefined
      ? { originCountry: originCountry.toUpperCase() }
      : {}),
    ...(hsCode !== undefined ? { hsCode } : {}),
    ...(midCode !== undefined ? { midCode } : {}),
    ...(material !== undefined ? { material } : {}),
    ...(unitOfMeasure !== undefined ? { unitOfMeasure } : {}),
    ...(optionalNumber(body, "weight") !== undefined
      ? { weight: optionalNumber(body, "weight") }
      : {}),
    ...(optionalNumber(body, "length") !== undefined
      ? { length: optionalNumber(body, "length") }
      : {}),
    ...(optionalNumber(body, "height") !== undefined
      ? { height: optionalNumber(body, "height") }
      : {}),
    ...(optionalNumber(body, "width") !== undefined
      ? { width: optionalNumber(body, "width") }
      : {}),
    requiresShipping: optionalBoolean(body, "requires_shipping") ?? true,
    ...(description !== undefined ? { description } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(thumbnail !== undefined ? { thumbnail } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    levels,
  };
}

function parseUpdateInventoryItemInput(
  input: unknown
): UpdateInventoryItemInput {
  const body = expectObject(input);
  const result: UpdateInventoryItemInput = {};

  assignNullable(result, "sku", body, "sku", 100);
  assignNullable(result, "originCountry", body, "origin_country", 2);
  assignNullable(result, "hsCode", body, "hs_code", 32);
  assignNullable(result, "midCode", body, "mid_code", 32);
  assignNullable(result, "material", body, "material", 100);
  assignNullable(result, "unitOfMeasure", body, "unit_of_measure", 32);
  assignNullable(result, "description", body, "description");
  assignNullable(result, "title", body, "title", 200);
  assignNullable(result, "thumbnail", body, "thumbnail", 500);

  for (const [field, key] of [
    ["weight", "weight"],
    ["length", "length"],
    ["height", "height"],
    ["width", "width"],
  ] as const) {
    if (body[field] !== undefined) {
      result[key] = optionalNumber(body, field) ?? null;
    }
  }

  if (body.requires_shipping !== undefined) {
    result.requiresShipping = optionalBoolean(body, "requires_shipping");
  }

  if (body.metadata !== undefined) {
    const metadata = optionalMetadata(body);
    if (metadata !== undefined) result.metadata = metadata;
  }

  return result;
}

function parseLevelsInput(
  value: unknown
): {
  locationId: string;
  stockedQuantity?: number;
  incomingQuantity?: number;
}[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new CommerceError("invalid_data", "location_levels must be an array");
  }

  return value.map((item, index) => {
    const body = expectObject(item, `location_levels[${index}]`);
    return {
      locationId: requiredString(body, "location_id", { maxLength: 64 }),
      ...(body.stocked_quantity !== undefined
        ? {
            stockedQuantity: parseQuantity(
              body,
              "stocked_quantity",
              false
            ) as number,
          }
        : {}),
      ...(body.incoming_quantity !== undefined
        ? {
            incomingQuantity: parseQuantity(
              body,
              "incoming_quantity",
              false
            ) as number,
          }
        : {}),
    };
  });
}

function parseInventoryLevelInput(input: unknown): InventoryLevelInput {
  const body = expectObject(input);
  return {
    locationId: requiredString(body, "location_id", { maxLength: 64 }),
    ...(body.stocked_quantity !== undefined
      ? { stockedQuantity: parseQuantity(body, "stocked_quantity", false) }
      : {}),
    ...(body.reserved_quantity !== undefined
      ? {
          reservedQuantity: parseQuantity(
            body,
            "reserved_quantity",
            false
          ),
        }
      : {}),
    ...(body.incoming_quantity !== undefined
      ? { incomingQuantity: parseQuantity(body, "incoming_quantity", false) }
      : {}),
    ...(() => {
      const metadata = optionalMetadata(body);
      return metadata !== undefined ? { metadata } : {};
    })(),
  };
}

function parseCreateReservationInput(
  input: unknown,
  createdBy?: string
): CreateReservationInput {
  const body = expectObject(input);

  return {
    inventoryItemId: requiredString(body, "inventory_item_id", {
      maxLength: 64,
    }),
    locationId: requiredString(body, "location_id", { maxLength: 64 }),
    quantity: parseQuantity(body, "quantity", true, 1) as number,
    ...(optionalString(body, "line_item_id", { maxLength: 64 }) !== undefined
      ? { lineItemId: optionalString(body, "line_item_id", { maxLength: 64 }) }
      : {}),
    allowBackorder: optionalBoolean(body, "allow_backorder") ?? false,
    ...(body.raw_quantity !== undefined
      ? { rawQuantity: expectObject(body.raw_quantity, "raw_quantity") }
      : {}),
    ...(optionalString(body, "external_id", { maxLength: 100 }) !== undefined
      ? { externalId: optionalString(body, "external_id", { maxLength: 100 }) }
      : {}),
    ...(optionalString(body, "description") !== undefined
      ? { description: optionalString(body, "description") }
      : {}),
    ...(optionalString(body, "created_by", { maxLength: 64 }) !== undefined
      ? { createdBy: optionalString(body, "created_by", { maxLength: 64 }) }
      : createdBy !== undefined
        ? { createdBy }
        : {}),
    ...(() => {
      const metadata = optionalMetadata(body);
      return metadata !== undefined ? { metadata } : {};
    })(),
  };
}

function parseVariantInventoryLinkInput(
  input: unknown
): VariantInventoryLinkInput {
  const body = expectObject(input);
  return {
    inventoryItemId: requiredString(body, "inventory_item_id", {
      maxLength: 64,
    }),
    requiredQuantity:
      body.required_quantity === undefined
        ? 1
        : (parseQuantity(body, "required_quantity", false, 1) as number),
  };
}

function parseQuantity(
  body: Record<string, unknown>,
  field: string,
  required: boolean,
  minimum = 0
): number | undefined {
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

function assignNullable(
  target: object,
  key: string,
  body: Record<string, unknown>,
  field: string,
  maxLength?: number
): void {
  if (body[field] === undefined) {
    return;
  }
  const store = target as Record<string, unknown>;
  if (body[field] === null || body[field] === "") {
    store[key] = null;
    return;
  }
  store[key] = optionalString(body, field, { maxLength }) ?? null;
}
