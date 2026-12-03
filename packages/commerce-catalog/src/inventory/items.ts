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
import type { BatchItem } from "drizzle-orm/batch";
import { loadLevelsByItemIds, assertLocations, parseQuantity } from "./_shared";
import { assertRequestObject } from "../_request";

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
  body: CreateInventoryItemRequest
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
  body: UpdateInventoryItemRequest
): Promise<InventoryItemDTO> {
  const current = await getInventoryItemById(db, storeId, itemId);
  const input = parseUpdateInventoryItemInput(body);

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
  body: InventoryLevelRequest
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

/** One entry of `location_levels` on inventory item create. */
export interface InventoryLevelCreateRequest {
  location_id?: string;
  stocked_quantity?: number;
  incoming_quantity?: number;
}

/** API body of `POST /inventory-items`. Untrusted fields, all optional. */
export interface CreateInventoryItemRequest {
  sku?: string;
  origin_country?: string;
  hs_code?: string;
  mid_code?: string;
  material?: string;
  unit_of_measure?: string;
  weight?: number;
  length?: number;
  height?: number;
  width?: number;
  requires_shipping?: boolean;
  description?: string;
  title?: string;
  thumbnail?: string;
  metadata?: Metadata;
  location_levels?: InventoryLevelCreateRequest[] | null;
}

/** API body of `POST /inventory-items/:id`. Untrusted fields, all optional. */
export interface UpdateInventoryItemRequest {
  sku?: string | null;
  origin_country?: string | null;
  hs_code?: string | null;
  mid_code?: string | null;
  material?: string | null;
  unit_of_measure?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  requires_shipping?: boolean;
  description?: string | null;
  title?: string | null;
  thumbnail?: string | null;
  metadata?: Metadata;
}

/** API body of `POST /inventory-items/:id/location-levels/:locationId`. */
export interface InventoryLevelRequest {
  location_id?: string;
  stocked_quantity?: number;
  reserved_quantity?: number;
  incoming_quantity?: number;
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

function parseCreateInventoryItemInput(
  input: CreateInventoryItemRequest
): CreateInventoryItemInput {
  assertRequestObject(input);
  const title = optionalString(input, "title", { maxLength: 200 });
  const sku = optionalString(input, "sku", { maxLength: 100 });
  const description = optionalString(input, "description");
  const thumbnail = optionalString(input, "thumbnail", { maxLength: 500 });
  const originCountry = optionalString(input, "origin_country", {
    maxLength: 2,
  });
  const hsCode = optionalString(input, "hs_code", { maxLength: 32 });
  const midCode = optionalString(input, "mid_code", { maxLength: 32 });
  const material = optionalString(input, "material", { maxLength: 100 });
  const unitOfMeasure = optionalString(input, "unit_of_measure", {
    maxLength: 32,
  });
  const metadata = optionalMetadata(input, "metadata");
  const weight = optionalNumber(input, "weight");
  const length = optionalNumber(input, "length");
  const height = optionalNumber(input, "height");
  const width = optionalNumber(input, "width");

  const levels = parseLevelsInput(input.location_levels);

  return {
    ...(sku !== undefined ? { sku } : {}),
    ...(originCountry !== undefined
      ? { originCountry: originCountry.toUpperCase() }
      : {}),
    ...(hsCode !== undefined ? { hsCode } : {}),
    ...(midCode !== undefined ? { midCode } : {}),
    ...(material !== undefined ? { material } : {}),
    ...(unitOfMeasure !== undefined ? { unitOfMeasure } : {}),
    ...(weight !== undefined ? { weight } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(width !== undefined ? { width } : {}),
    requiresShipping: optionalBoolean(input, "requires_shipping") ?? true,
    ...(description !== undefined ? { description } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(thumbnail !== undefined ? { thumbnail } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    levels,
  };
}

function parseUpdateInventoryItemInput(
  input: UpdateInventoryItemRequest
): UpdateInventoryItemInput {
  assertRequestObject(input);
  const result: UpdateInventoryItemInput = {};

  assignNullable(result, "sku", input.sku, "sku", 100);
  assignNullable(
    result,
    "originCountry",
    input.origin_country,
    "origin_country",
    2
  );
  assignNullable(result, "hsCode", input.hs_code, "hs_code", 32);
  assignNullable(result, "midCode", input.mid_code, "mid_code", 32);
  assignNullable(result, "material", input.material, "material", 100);
  assignNullable(
    result,
    "unitOfMeasure",
    input.unit_of_measure,
    "unit_of_measure",
    32
  );
  assignNullable(result, "description", input.description, "description");
  assignNullable(result, "title", input.title, "title", 200);
  assignNullable(result, "thumbnail", input.thumbnail, "thumbnail", 500);

  if (input.weight !== undefined)
    result.weight = optionalNumber(input, "weight") ?? null;
  if (input.length !== undefined)
    result.length = optionalNumber(input, "length") ?? null;
  if (input.height !== undefined)
    result.height = optionalNumber(input, "height") ?? null;
  if (input.width !== undefined)
    result.width = optionalNumber(input, "width") ?? null;

  if (input.requires_shipping !== undefined) {
    result.requiresShipping = optionalBoolean(input, "requires_shipping");
  }

  if (input.metadata !== undefined) {
    const metadata = optionalMetadata(input, "metadata");
    if (metadata !== undefined) result.metadata = metadata;
  }

  return result;
}

function parseLevelsInput(
  value: InventoryLevelCreateRequest[] | null | undefined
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
    assertRequestObject(item, `location_levels[${index}]`);
    return {
      locationId: requiredString(item, "location_id", { maxLength: 64 }),
      ...(item.stocked_quantity !== undefined
        ? {
            stockedQuantity: parseQuantity(
              item,
              "stocked_quantity",
              false
            ) as number,
          }
        : {}),
      ...(item.incoming_quantity !== undefined
        ? {
            incomingQuantity: parseQuantity(
              item,
              "incoming_quantity",
              false
            ) as number,
          }
        : {}),
    };
  });
}

function parseInventoryLevelInput(
  input: InventoryLevelRequest
): InventoryLevelInput {
  assertRequestObject(input);
  return {
    locationId: requiredString(input, "location_id", { maxLength: 64 }),
    ...(input.stocked_quantity !== undefined
      ? { stockedQuantity: parseQuantity(input, "stocked_quantity", false) }
      : {}),
    ...(input.reserved_quantity !== undefined
      ? {
          reservedQuantity: parseQuantity(input, "reserved_quantity", false),
        }
      : {}),
    ...(input.incoming_quantity !== undefined
      ? { incomingQuantity: parseQuantity(input, "incoming_quantity", false) }
      : {}),
    ...(() => {
      const metadata = optionalMetadata(input, "metadata");
      return metadata !== undefined ? { metadata } : {};
    })(),
  };
}

/**
 * Assigns an optional, nullable string field during an update. `undefined`
 * keeps the field untouched, `null` and `""` clear it, and any other value is
 * trimmed and length-checked exactly like `optionalString`.
 */
function assignNullable<K extends string>(
  target: Partial<Record<K, string | null>>,
  key: K,
  value: string | null | undefined,
  field: string,
  maxLength?: number
): void {
  if (value === undefined) {
    return;
  }
  if (value === null || value === "") {
    target[key] = null;
    return;
  }
  if (typeof value !== "string") {
    throw new CommerceError("invalid_data", `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (maxLength && trimmed.length > maxLength) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be at most ${maxLength} characters`
    );
  }
  target[key] = trimmed;
}
