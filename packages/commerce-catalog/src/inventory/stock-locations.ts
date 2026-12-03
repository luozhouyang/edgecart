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
import type { BatchItem } from "drizzle-orm/batch";
import { assertRequestObject } from "../_request";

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
  body: CreateStockLocationRequest
): Promise<StockLocationDTO> {
  const input = parseCreateStockLocationInput(body);
  const locationId = newId(ID_PREFIX.stockLocation);
  const addressId = input.address
    ? newId(ID_PREFIX.stockLocationAddress)
    : undefined;

  const statements: BatchItem<"sqlite">[] = [];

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

  const [firstStatement, ...restStatements] = statements;
  await db.batch([firstStatement, ...restStatements]);

  return await getStockLocationById(db, storeId, locationId);
}

export async function updateStockLocationForStore(
  db: CommerceDatabase,
  storeId: string,
  locationId: string,
  body: UpdateStockLocationRequest
): Promise<StockLocationDTO> {
  const current = await getStockLocationById(db, storeId, locationId);
  const input = parseUpdateStockLocationInput(body);

  const set: Partial<typeof stockLocation.$inferInsert> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  const statements: BatchItem<"sqlite">[] = [];
  let nextAddressId: string | null | undefined;

  if (input.address === null) {
    nextAddressId = null;
  } else if (input.address !== undefined) {
    if (current.address_id) {
      statements.push(
        db
          .update(stockLocationAddress)
          .set(input.address)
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
          ...input.address,
        })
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
        .set(set)
        .where(
          and(
            eq(stockLocation.id, locationId),
            eq(stockLocation.storeId, storeId)
          )
        )
    );
  }

  if (statements.length > 0) {
    const [firstStatement, ...restStatements] = statements;
    await db.batch([firstStatement, ...restStatements]);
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

/** Nested `address` object on stock location create/update. */
export interface StockLocationAddressRequest {
  company?: string;
  address_1?: string;
  address_2?: string;
  city?: string;
  country_code?: string;
  province?: string;
  postal_code?: string;
  phone?: string;
}

/** API body of `POST /stock-locations`. Untrusted fields, all optional. */
export interface CreateStockLocationRequest {
  name?: string;
  address?: StockLocationAddressRequest | null;
  metadata?: Metadata;
}

/** API body of `POST /stock-locations/:id`. Untrusted fields, all optional. */
export interface UpdateStockLocationRequest {
  name?: string;
  address?: StockLocationAddressRequest | null;
  metadata?: Metadata;
}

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
  input: CreateStockLocationRequest
): CreateStockLocationInput {
  assertRequestObject(input);
  const name = requiredString(input, "name", { maxLength: 200 });
  const address = parseAddress(input.address);
  const metadata = optionalMetadata(input, "metadata");

  return {
    name,
    ...(address !== undefined ? { address } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseUpdateStockLocationInput(
  input: UpdateStockLocationRequest
): UpdateStockLocationInput {
  assertRequestObject(input);
  const result: UpdateStockLocationInput = {};

  const name = optionalString(input, "name", { maxLength: 200 });
  if (name !== undefined) {
    if (name === "") {
      throw new CommerceError(
        "invalid_data",
        "name must be a non-empty string"
      );
    }
    result.name = name;
  }

  if (input.address !== undefined) {
    result.address =
      input.address === null ? null : (parseAddress(input.address) ?? {});
  }

  if (input.metadata !== undefined) {
    const metadata = optionalMetadata(input, "metadata");
    if (metadata !== undefined) result.metadata = metadata;
  }

  return result;
}

function parseAddress(
  value: StockLocationAddressRequest | null | undefined
): AddressInput | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  assertRequestObject(value, "address");
  const body = value;
  const hash: AddressInput = {};

  const mappings: [
    keyof AddressInput,
    keyof StockLocationAddressRequest,
    number | undefined,
  ][] = [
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
    const fieldValue = optionalString(body, field, { maxLength });
    if (fieldValue !== undefined && fieldValue !== "") {
      hash[key] =
        key === "countryCode" ? fieldValue.toUpperCase() : fieldValue;
    }
  }

  return hash;
}
