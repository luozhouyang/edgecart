import {
  stockLocation,
  toStockLocationDTO,
  CommerceError,
  stockLocationAddress,
  newId,
  ID_PREFIX,
  mergeMetadata,
  inventoryLevel,
  reservationItem,
  inChunks,
  expectObject,
  requiredString,
  optionalMetadata,
  optionalString,
} from "@edgecart/commerce-core";
import type {
  StockLocationDTO,
  CommerceDatabase,
  ListParams,
  StockLocationAddressRow,
  Metadata,
} from "@edgecart/commerce-core";
import { eq, isNull, like, and, count, asc, desc, inArray } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

export interface StockLocationListResult {
  stockLocations: StockLocationDTO[];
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
