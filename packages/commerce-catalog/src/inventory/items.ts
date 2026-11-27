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
  expectObject,
  optionalString,
  optionalMetadata,
  optionalNumber,
  optionalBoolean,
  requiredString,
} from "@edgecart/commerce-core";
import type {
  InventoryItemDTO,
  CommerceDatabase,
  ListParams,
  InventoryLevelDTO,
  Metadata,
} from "@edgecart/commerce-core";
import { eq, isNull, or, like, and, inArray, count, asc, desc } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { loadLevelsByItemIds, assertLocations, parseQuantity } from "./_shared";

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
