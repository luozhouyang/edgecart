import {
  reservationItem,
  toReservationItemDTO,
  CommerceError,
  inventoryLevel,
  newId,
  ID_PREFIX,
  errorMatchesConstraint,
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
import { assertRequestObject } from "../_request";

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
  body: CreateReservationRequest,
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

/** API body of `POST /reservations`. Untrusted fields, all optional. */
export interface CreateReservationRequest {
  inventory_item_id?: string;
  location_id?: string;
  quantity?: number;
  line_item_id?: string;
  allow_backorder?: boolean;
  raw_quantity?: Metadata | null;
  external_id?: string;
  description?: string;
  created_by?: string;
  metadata?: Metadata;
}

interface CreateReservationInput {
  inventoryItemId: string;
  locationId: string;
  quantity: number;
  lineItemId?: string;
  allowBackorder: boolean;
  rawQuantity?: Metadata;
  externalId?: string;
  description?: string;
  createdBy?: string;
  metadata?: Metadata;
}

function parseCreateReservationInput(
  input: CreateReservationRequest,
  createdBy?: string
): CreateReservationInput {
  assertRequestObject(input);

  const inventoryItemId = requiredString(input, "inventory_item_id", {
    maxLength: 64,
  });
  const locationId = requiredString(input, "location_id", { maxLength: 64 });
  const quantity = parseQuantity(input, "quantity", true, 1) as number;
  const lineItemId = optionalString(input, "line_item_id", { maxLength: 64 });
  const rawQuantity = parseRawQuantity(input.raw_quantity);
  const externalId = optionalString(input, "external_id", { maxLength: 100 });
  const description = optionalString(input, "description");
  const requestedCreatedBy = optionalString(input, "created_by", {
    maxLength: 64,
  });
  const metadata = optionalMetadata(input, "metadata");

  return {
    inventoryItemId,
    locationId,
    quantity,
    ...(lineItemId !== undefined ? { lineItemId } : {}),
    allowBackorder: optionalBoolean(input, "allow_backorder") ?? false,
    ...(rawQuantity !== undefined ? { rawQuantity } : {}),
    ...(externalId !== undefined ? { externalId } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(requestedCreatedBy !== undefined
      ? { createdBy: requestedCreatedBy }
      : createdBy !== undefined
        ? { createdBy }
        : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseRawQuantity(
  value: Metadata | null | undefined
): Metadata | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CommerceError("invalid_data", "raw_quantity must be an object");
  }
  return value;
}
