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
} from "@edgecart/commerce-core";
import type { CommerceDatabase, ListParams, StockLocationAddressRow } from "@edgecart/commerce-core";
import type { StockLocationDTO } from "@edgecart/contract";
import type {
  CreateStockLocationInput,
  UpdateStockLocationInput,
} from "@edgecart/api-schemas";
import { eq, isNull, like, and, count, asc, desc, inArray } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";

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
  input: CreateStockLocationInput
): Promise<StockLocationDTO> {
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
  input: UpdateStockLocationInput
): Promise<StockLocationDTO> {
  const current = await getStockLocationById(db, storeId, locationId);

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
