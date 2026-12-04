import {
  reservationItem,
  toReservationItemDTO,
  CommerceError,
  inventoryLevel,
  newId,
  ID_PREFIX,
  errorMatchesConstraint,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, ListParams } from "@edgecart/commerce-core";
import type { ReservationItemDTO } from "@edgecart/contract";
import type { CreateReservationInput } from "@edgecart/api-schemas";
import { eq, isNull, and, count, asc, desc } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { assertInventoryItem, assertLocations } from "./_shared";

export interface ReservationListResult {
  reservations: ReservationItemDTO[];
  count: number;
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
  input: CreateReservationInput,
  createdBy?: string
): Promise<ReservationItemDTO> {
  const createdByValue =
    input.createdBy !== undefined ? input.createdBy : createdBy;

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
      createdBy: createdByValue ?? null,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    if (errorMatchesConstraint(error, "insufficient_stock")) {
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
