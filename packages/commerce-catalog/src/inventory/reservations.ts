import {
  reservationItem,
  toReservationItemDTO,
  CommerceError,
  inventoryLevel,
  newId,
  ID_PREFIX,
  errorMatchesConstraint,
  expectObject,
  requiredString,
  optionalString,
  optionalBoolean,
  optionalMetadata,
} from "@edgecart/commerce-core";
import type {
  ReservationItemDTO,
  CommerceDatabase,
  ListParams,
  Metadata,
} from "@edgecart/commerce-core";
import { eq, isNull, and, count, asc, desc } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { assertInventoryItem, assertLocations, parseQuantity } from "./_shared";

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
