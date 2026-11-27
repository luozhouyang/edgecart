import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { inChunks } from "../common/chunks";
import { CommerceError, isUniqueViolation } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import type { ListParams } from "../common/pagination";
import {
  expectObject,
  optionalBoolean,
  optionalEnum,
  optionalMetadata,
  optionalNumber,
  optionalString,
  requiredString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import {
  toFulfillmentDTO,
  toFulfillmentSetDTO,
  toServiceZoneDTO,
  toShippingOptionDTO,
  toShippingOptionTypeDTO,
  toShippingProfileDTO,
  type CalculatedShippingPriceDTO,
  type FulfillmentDTO,
  type FulfillmentSetDTO,
  type ServiceZoneDTO,
  type ShippingOptionDTO,
  type ShippingOptionPriceRow,
  type ShippingOptionTypeDTO,
  type ShippingProfileDTO,
} from "../dto/fulfillment";
import {
  fulfillment,
  fulfillmentAddress,
  fulfillmentItem,
  fulfillmentLabel,
  fulfillmentSet,
  serviceZone,
  shippingOption,
  shippingOptionPrice,
  shippingOptionType,
  shippingProfile,
} from "../schema/fulfillment";
import { productVariant } from "../schema/catalog";
import {
  inventoryItem,
  inventoryLevel,
  productVariantInventoryItem,
  reservationItem,
  stockLocation,
} from "../schema/inventory";
import {
  order,
  orderAddress,
  orderItem,
  orderLineItem,
  type OrderFulfillmentStatus,
} from "../schema/order";
import { getCartForStore } from "./cart";
import { buildOutboxEventStatement } from "./observability";

export interface FulfillmentListResult {
  fulfillments: FulfillmentDTO[];
}

export interface ShippingOptionListResult {
  shippingOptions: ShippingOptionDTO[];
  count: number;
}

export interface ShippingOptionFilters {
  serviceZoneId?: string;
  shippingProfileId?: string;
  providerId?: string;
}

interface FulfillmentInputItem {
  id: string;
  quantity: number;
}

interface InventoryAllocation {
  item_id: string;
  inventory_item_id: string;
  location_id: string;
  /** Inventory-component units, not ordered units. */
  quantity: number;
  allow_backorder?: boolean;
  /** Component units required per ordered unit at fulfillment time. */
  required_quantity?: number;
}

interface VariantInventoryInfo {
  managesInventory: boolean;
  links: { inventoryItemId: string; requiredQuantity: number }[];
}

interface ReservationRow {
  id: string;
  inventoryItemId: string;
  lineItemId: string | null;
  locationId: string;
  quantity: number;
  allowBackorder: boolean;
  rawQuantity: Record<string, unknown> | null;
  externalId: string | null;
  description: string | null;
  createdBy: string | null;
  metadata: Record<string, unknown> | null;
}

// ---------------------------------------------------------------------------
// fulfillment sets / service zones / profiles / option types
// ---------------------------------------------------------------------------

export async function createFulfillmentSetForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<FulfillmentSetDTO> {
  const input = parseFulfillmentSetInput(body);
  const id = newId(ID_PREFIX.fulfillmentSet);

  try {
    await db.insert(fulfillmentSet).values({
      id,
      storeId,
      name: input.name,
      type: input.type,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    throwTranslateUnique(error, "Fulfillment set already exists");
  }

  const row = await getFulfillmentSetRow(db, storeId, id);
  return toFulfillmentSetDTO(row);
}

export async function listFulfillmentSetsForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<FulfillmentSetDTO[]> {
  const rows = await db
    .select()
    .from(fulfillmentSet)
    .where(
      and(eq(fulfillmentSet.storeId, storeId), isNull(fulfillmentSet.deletedAt))
    )
    .orderBy(asc(fulfillmentSet.createdAt));

  return rows.map(toFulfillmentSetDTO);
}

export async function getFulfillmentSetForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<FulfillmentSetDTO> {
  return toFulfillmentSetDTO(await getFulfillmentSetRow(db, storeId, id));
}

export async function createServiceZoneForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<ServiceZoneDTO> {
  const input = parseServiceZoneInput(body);
  await getFulfillmentSetRow(db, storeId, input.fulfillmentSetId);
  const id = newId(ID_PREFIX.serviceZone);

  try {
    await db.insert(serviceZone).values({
      id,
      storeId,
      name: input.name,
      fulfillmentSetId: input.fulfillmentSetId,
      geoZones: input.geoZones ?? [],
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    throwTranslateUnique(error, "Service zone already exists");
  }

  return toServiceZoneDTO(await getServiceZoneRow(db, storeId, id));
}

export async function listServiceZonesForStore(
  db: CommerceDatabase,
  storeId: string,
  filters: { fulfillmentSetId?: string } = {}
): Promise<ServiceZoneDTO[]> {
  const conditions: SQL[] = [
    eq(serviceZone.storeId, storeId),
    isNull(serviceZone.deletedAt),
  ];
  if (filters.fulfillmentSetId) {
    conditions.push(eq(serviceZone.fulfillmentSetId, filters.fulfillmentSetId));
  }

  const rows = await db
    .select()
    .from(serviceZone)
    .where(and(...conditions))
    .orderBy(asc(serviceZone.createdAt));

  return rows.map(toServiceZoneDTO);
}

export async function getServiceZoneForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<ServiceZoneDTO> {
  return toServiceZoneDTO(await getServiceZoneRow(db, storeId, id));
}

export async function createShippingProfileForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<ShippingProfileDTO> {
  const input = parseShippingProfileInput(body);
  const id = newId(ID_PREFIX.shippingProfile);

  try {
    await db.insert(shippingProfile).values({
      id,
      storeId,
      name: input.name,
      type: input.type,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    throwTranslateUnique(error, "Shipping profile already exists");
  }

  return toShippingProfileDTO(await getShippingProfileRow(db, storeId, id));
}

export async function listShippingProfilesForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<ShippingProfileDTO[]> {
  const rows = await db
    .select()
    .from(shippingProfile)
    .where(
      and(
        eq(shippingProfile.storeId, storeId),
        isNull(shippingProfile.deletedAt)
      )
    )
    .orderBy(asc(shippingProfile.createdAt));

  return rows.map(toShippingProfileDTO);
}

export async function getShippingProfileForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<ShippingProfileDTO> {
  return toShippingProfileDTO(await getShippingProfileRow(db, storeId, id));
}

export async function createShippingOptionTypeForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<ShippingOptionTypeDTO> {
  const input = parseShippingOptionTypeInput(body);
  const id = newId(ID_PREFIX.shippingOptionType);

  try {
    await db.insert(shippingOptionType).values({
      id,
      storeId,
      label: input.label,
      description: input.description ?? null,
      code: input.code,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    throwTranslateUnique(error, "Shipping option type already exists");
  }

  return toShippingOptionTypeDTO(
    await getShippingOptionTypeRow(db, storeId, id)
  );
}

export async function listShippingOptionTypesForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<ShippingOptionTypeDTO[]> {
  const rows = await db
    .select()
    .from(shippingOptionType)
    .where(
      and(
        eq(shippingOptionType.storeId, storeId),
        isNull(shippingOptionType.deletedAt)
      )
    )
    .orderBy(asc(shippingOptionType.createdAt));

  return rows.map(toShippingOptionTypeDTO);
}

// ---------------------------------------------------------------------------
// shipping options
// ---------------------------------------------------------------------------

export async function createShippingOptionForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<ShippingOptionDTO> {
  const input = parseShippingOptionInput(body, true);
  if (input.name === undefined) {
    throw new CommerceError("invalid_data", "name is required");
  }
  await assertShippingOptionReferences(db, storeId, input);

  const id = newId(ID_PREFIX.shippingOption);
  const prices = input.prices ?? [];
  const statements: unknown[] = [
    db.insert(shippingOption).values({
      id,
      storeId,
      name: input.name,
      priceType: input.priceType ?? "flat",
      data: input.data ?? null,
      serviceZoneId: input.serviceZoneId ?? null,
      shippingProfileId: input.shippingProfileId ?? null,
      providerId: input.providerId ?? null,
      shippingOptionTypeId: input.shippingOptionTypeId ?? null,
      metadata: input.metadata ?? null,
    }),
  ];

  if (prices.length > 0) {
    statements.push(
      db.insert(shippingOptionPrice).values(
        prices.map((price) => ({
          id: newId(ID_PREFIX.shippingOptionPrice),
          storeId,
          shippingOptionId: id,
          currencyCode: price.currencyCode,
          regionId: price.regionId ?? null,
          amount: price.amount,
        }))
      )
    );
  }

  try {
    await db.batch(statements as never);
  } catch (error) {
    throwTranslateUnique(error, "Shipping option or price already exists");
  }

  return await getShippingOptionForStore(db, storeId, id);
}

export async function listShippingOptionsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: ShippingOptionFilters = {}
): Promise<ShippingOptionListResult> {
  const conditions: SQL[] = [
    eq(shippingOption.storeId, storeId),
    isNull(shippingOption.deletedAt),
  ];
  if (filters.serviceZoneId) {
    conditions.push(eq(shippingOption.serviceZoneId, filters.serviceZoneId));
  }
  if (filters.shippingProfileId) {
    conditions.push(
      eq(shippingOption.shippingProfileId, filters.shippingProfileId)
    );
  }
  if (filters.providerId) {
    conditions.push(eq(shippingOption.providerId, filters.providerId));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(shippingOption)
    .where(where);

  const orderColumn =
    params.order?.field === "updated_at"
      ? shippingOption.updatedAt
      : shippingOption.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(shippingOption)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  return {
    shippingOptions: await loadShippingOptionDTOs(
      db,
      storeId,
      rows,
      null,
      null
    ),
    count: Number(value),
  };
}

export async function getShippingOptionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<ShippingOptionDTO> {
  const row = await getShippingOptionRow(db, storeId, id);
  const [dto] = await loadShippingOptionDTOs(db, storeId, [row], null, null);
  return dto;
}

export async function updateShippingOptionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  body: unknown
): Promise<ShippingOptionDTO> {
  const existing = await getShippingOptionRow(db, storeId, id);
  const input = parseShippingOptionInput(body, false);
  await assertShippingOptionReferences(db, storeId, input);

  const statements: unknown[] = [
    db
      .update(shippingOption)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.priceType !== undefined
          ? { priceType: input.priceType }
          : {}),
        ...(input.data !== undefined ? { data: input.data } : {}),
        ...(input.serviceZoneId !== undefined
          ? { serviceZoneId: input.serviceZoneId }
          : {}),
        ...(input.shippingProfileId !== undefined
          ? { shippingProfileId: input.shippingProfileId }
          : {}),
        ...(input.providerId !== undefined
          ? { providerId: input.providerId }
          : {}),
        ...(input.shippingOptionTypeId !== undefined
          ? { shippingOptionTypeId: input.shippingOptionTypeId }
          : {}),
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      })
      .where(
        and(
          eq(shippingOption.id, existing.id),
          eq(shippingOption.storeId, storeId)
        )
      ),
  ];

  if (input.prices !== undefined) {
    statements.push(
      db
        .delete(shippingOptionPrice)
        .where(eq(shippingOptionPrice.shippingOptionId, existing.id))
    );
    if (input.prices.length > 0) {
      statements.push(
        db.insert(shippingOptionPrice).values(
          input.prices.map((price) => ({
            id: newId(ID_PREFIX.shippingOptionPrice),
            storeId,
            shippingOptionId: existing.id,
            currencyCode: price.currencyCode,
            regionId: price.regionId ?? null,
            amount: price.amount,
          }))
        )
      );
    }
  }

  try {
    await db.batch(statements as never);
  } catch (error) {
    throwTranslateUnique(error, "Shipping option price already exists");
  }

  return await getShippingOptionForStore(db, storeId, id);
}

export async function deleteShippingOptionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<void> {
  await getShippingOptionRow(db, storeId, id);
  await db
    .update(shippingOption)
    .set({ deletedAt: new Date() })
    .where(
      and(eq(shippingOption.id, id), eq(shippingOption.storeId, storeId))
    );
}

export async function listStoreShippingOptionsForStore(
  db: CommerceDatabase,
  storeId: string,
  query: {
    cartId?: string;
    countryCode?: string;
    currencyCode?: string;
    regionId?: string;
  }
): Promise<ShippingOptionDTO[]> {
  let currencyCode = query.currencyCode;
  let regionId = query.regionId;
  let countryCode = query.countryCode;

  if (query.cartId) {
    const cart = await getCartForStore(db, storeId, query.cartId);
    currencyCode = currencyCode ?? cart.currency_code;
    regionId = regionId ?? cart.region_id ?? undefined;
    countryCode =
      countryCode ?? cart.shipping_address?.country_code ?? undefined;
  }

  if (!currencyCode) {
    throw new CommerceError(
      "invalid_data",
      "cart_id or currency_code is required"
    );
  }

  const rows = await db
    .select()
    .from(shippingOption)
    .where(
      and(
        eq(shippingOption.storeId, storeId),
        isNull(shippingOption.deletedAt)
      )
    )
    .orderBy(asc(shippingOption.createdAt));

  const zoneIds = Array.from(
    new Set(
      rows
        .map((row) => row.serviceZoneId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const zones =
    zoneIds.length > 0
      ? await inChunks(zoneIds, (part) =>
          db
            .select()
            .from(serviceZone)
            .where(
              and(
                eq(serviceZone.storeId, storeId),
                inArray(serviceZone.id, part)
              )
            )
        )
      : [];
  const zoneById = new Map(zones.map((zone) => [zone.id, zone]));

  const eligible =
    countryCode === undefined
      ? rows
      : rows.filter((row) => {
          const zone = row.serviceZoneId
            ? zoneById.get(row.serviceZoneId)
            : null;
          if (!zone) {
            return true;
          }
          return zoneMatchesCountry(zone.geoZones, countryCode);
        });

  return await loadShippingOptionDTOs(
    db,
    storeId,
    eligible,
    currencyCode,
    regionId ?? null
  );
}

// ---------------------------------------------------------------------------
// fulfillments
// ---------------------------------------------------------------------------

export async function createFulfillmentForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  body: unknown,
  actorId?: string
): Promise<FulfillmentDTO> {
  const input = parseCreateFulfillmentInput(body);
  const orderRow = await getOrderRow(db, storeId, orderId);

  if (orderRow.status === "canceled") {
    throw new CommerceError("conflict", "Order is canceled");
  }
  if (orderRow.status === "archived") {
    throw new CommerceError("conflict", "Order is archived");
  }

  if (input.shippingOptionId) {
    const [option] = await db
      .select({ id: shippingOption.id })
      .from(shippingOption)
      .where(
        and(
          eq(shippingOption.id, input.shippingOptionId),
          eq(shippingOption.storeId, storeId),
          isNull(shippingOption.deletedAt)
        )
      )
      .limit(1);
    if (!option) {
      throw new CommerceError("not_found", "Shipping option not found");
    }
  }

  if (input.locationId) {
    const [location] = await db
      .select({ id: stockLocation.id })
      .from(stockLocation)
      .where(
        and(
          eq(stockLocation.id, input.locationId),
          eq(stockLocation.storeId, storeId),
          isNull(stockLocation.deletedAt)
        )
      )
      .limit(1);
    if (!location) {
      throw new CommerceError("not_found", "Stock location not found");
    }
  }

  const lineRows = await inChunks(
    input.items.map((item) => item.id),
    (part) =>
      db
        .select()
        .from(orderLineItem)
        .where(
          and(
            eq(orderLineItem.storeId, storeId),
            eq(orderLineItem.orderId, orderId),
            inArray(orderLineItem.id, part)
          )
        )
  );
  const lineById = new Map(lineRows.map((line) => [line.id, line]));

  for (const item of input.items) {
    if (!lineById.has(item.id)) {
      throw new CommerceError(
        "not_found",
        `Order line item not found: ${item.id}`
      );
    }
  }

  const itemRows = await db
    .select()
    .from(orderItem)
    .where(
      and(eq(orderItem.storeId, storeId), eq(orderItem.orderId, orderId))
    );
  const latestItemByLine = latestItemsByLine(itemRows);

  for (const requested of input.items) {
    const line = lineById.get(requested.id)!;
    const current = latestItemByLine.get(requested.id);
    const fulfilled = current?.fulfilledQuantity ?? 0;
    const remaining = line.quantity - fulfilled;
    if (requested.quantity > remaining) {
      throw new CommerceError(
        "invalid_data",
        `quantity exceeds remaining ${remaining} for item ${requested.id}`
      );
    }
  }

  const fulfillmentId = newId(ID_PREFIX.fulfillment);
  const now = new Date();
  const allocations: InventoryAllocation[] = [];
  const headerStatements: unknown[] = [];
  const statements: unknown[] = [];

  let deliveryAddressId: string | null = null;
  const addressSource = input.deliveryAddress ?? null;
  if (addressSource) {
    deliveryAddressId = newId(ID_PREFIX.fulfillmentAddress);
    headerStatements.push(
      db.insert(fulfillmentAddress).values({
        id: deliveryAddressId,
        storeId,
        company: addressSource.company ?? null,
        firstName: addressSource.firstName ?? null,
        lastName: addressSource.lastName ?? null,
        address1: addressSource.address1 ?? null,
        address2: addressSource.address2 ?? null,
        city: addressSource.city ?? null,
        countryCode: addressSource.countryCode ?? null,
        province: addressSource.province ?? null,
        postalCode: addressSource.postalCode ?? null,
        phone: addressSource.phone ?? null,
      })
    );
  } else if (input.requiresShipping && orderRow.shippingAddressId) {
    const [source] = await db
      .select()
      .from(orderAddress)
      .where(
        and(
          eq(orderAddress.id, orderRow.shippingAddressId),
          eq(orderAddress.storeId, storeId)
        )
      )
      .limit(1);
    if (source) {
      deliveryAddressId = newId(ID_PREFIX.fulfillmentAddress);
      headerStatements.push(
        db.insert(fulfillmentAddress).values({
          id: deliveryAddressId,
          storeId,
          company: source.company ?? null,
          firstName: source.firstName ?? null,
          lastName: source.lastName ?? null,
          address1: source.address1 ?? null,
          address2: source.address2 ?? null,
          city: source.city ?? null,
          countryCode: source.countryCode ?? null,
          province: source.province ?? null,
          postalCode: source.postalCode ?? null,
          phone: source.phone ?? null,
        })
      );
    }
  }

  const lineIds = input.items.map((item) => item.id);
  const reservations = (await inChunks(lineIds, (part) =>
    db
      .select()
      .from(reservationItem)
      .where(
        and(
          eq(reservationItem.storeId, storeId),
          inArray(reservationItem.lineItemId, part),
          isNull(reservationItem.deletedAt)
        )
      )
      .orderBy(asc(reservationItem.createdAt))
  )) as unknown as ReservationRow[];

  const reservationsByLine = new Map<string, ReservationRow[]>();
  for (const reservation of reservations) {
    if (!reservation.lineItemId) {
      continue;
    }
    const list = reservationsByLine.get(reservation.lineItemId) ?? [];
    list.push(reservation);
    reservationsByLine.set(reservation.lineItemId, list);
  }

  // Reservation quantities are inventory-component units, while fulfillment
  // items are ordered units. Resolve the per-unit component requirement from
  // the variant links before consuming reservations.
  const variantLinks = await loadVariantInventoryLinks(
    db,
    storeId,
    lineRows.map((line) => line.variantId)
  );

  const consumption = new Map<
    string,
    { reservation: ReservationRow; quantity: number; requiredQuantity: number }
  >();

  for (const requested of input.items) {
    const line = lineById.get(requested.id)!;
    const variant = line.variantId ? variantLinks.get(line.variantId) : null;
    if (variant && !variant.managesInventory) {
      continue;
    }

    for (const link of variant?.links ?? []) {
      let needed = requested.quantity * link.requiredQuantity;
      const componentReservations = (
        reservationsByLine.get(requested.id) ?? []
      ).filter(
        (reservation) =>
          reservation.inventoryItemId === link.inventoryItemId
      );

      for (const reservation of componentReservations) {
        if (needed <= 0) {
          break;
        }
        const take = Math.min(needed, reservation.quantity);
        if (take <= 0) {
          continue;
        }
        const existing = consumption.get(reservation.id);
        if (existing) {
          existing.quantity += take;
        } else {
          consumption.set(reservation.id, {
            reservation,
            quantity: take,
            requiredQuantity: link.requiredQuantity,
          });
        }
        needed -= take;
      }

      if (needed > 0) {
        throw new CommerceError(
          "conflict",
          `Insufficient reserved inventory for item ${requested.id}`
        );
      }
    }
  }

  await assertStockForConsumption(db, storeId, consumption);

  for (const { reservation, quantity, requiredQuantity } of consumption.values()) {
    statements.push(
      db
        .update(reservationItem)
        .set({ deletedAt: now })
        .where(eq(reservationItem.id, reservation.id))
    );

    if (quantity < reservation.quantity) {
      statements.push(
        db.insert(reservationItem).values({
          id: newId(ID_PREFIX.reservationItem),
          storeId,
          inventoryItemId: reservation.inventoryItemId,
          lineItemId: reservation.lineItemId,
          locationId: reservation.locationId,
          quantity: reservation.quantity - quantity,
          allowBackorder: reservation.allowBackorder,
          rawQuantity: reservation.rawQuantity,
          externalId: reservation.externalId,
          description: reservation.description,
          createdBy: reservation.createdBy,
          // Unique per source reservation: a concurrent fulfillment that
          // read the same unresolved row aborts instead of double-splitting.
          splitFrom: reservation.id,
          metadata: {
            ...(reservation.metadata ?? {}),
            split_from: reservation.id,
          },
        })
      );
    }

    statements.push(
      db
        .update(inventoryLevel)
        .set({
          stockedQuantity: sql`${inventoryLevel.stockedQuantity} - ${quantity}`,
        })
        .where(
          and(
            eq(inventoryLevel.storeId, storeId),
            eq(inventoryLevel.inventoryItemId, reservation.inventoryItemId),
            eq(inventoryLevel.locationId, reservation.locationId),
            isNull(inventoryLevel.deletedAt)
          )
        )
    );

    allocations.push({
      item_id: reservation.lineItemId!,
      inventory_item_id: reservation.inventoryItemId,
      location_id: reservation.locationId,
      quantity,
      allow_backorder: reservation.allowBackorder,
      required_quantity: requiredQuantity,
    });
  }

  const locationId =
    input.locationId ??
    allocations[0]?.location_id ??
    null;

  const fulfillmentStatements: unknown[] = [
    db.insert(fulfillment).values({
      id: fulfillmentId,
      storeId,
      orderId,
      locationId,
      providerId: input.providerId ?? null,
      shippingOptionId: input.shippingOptionId ?? null,
      requiresShipping: input.requiresShipping,
      data: {
        ...(input.data ?? {}),
        ...(allocations.length > 0
          ? { inventory_allocations: allocations }
          : {}),
      },
      deliveryAddressId,
      packedAt: now,
      createdBy: actorId ?? null,
      metadata: input.metadata ?? null,
    }),
    db.insert(fulfillmentItem).values(
      input.items.map((item) => ({
        id: newId(ID_PREFIX.fulfillmentItem),
        storeId,
        fulfillmentId,
        itemId: item.id,
        quantity: item.quantity,
      }))
    ),
  ];

  for (const label of input.labels ?? []) {
    statements.push(
      db.insert(fulfillmentLabel).values({
        id: newId(ID_PREFIX.fulfillmentLabel),
        storeId,
        fulfillmentId,
        trackingNumber: label.trackingNumber,
        trackingUrl: label.trackingUrl ?? null,
        labelUrl: label.labelUrl ?? null,
      })
    );
  }

  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "fulfillment.created",
      aggregateType: "fulfillment",
      aggregateId: fulfillmentId,
      payload: {
        fulfillment_id: fulfillmentId,
        order_id: orderId,
        location_id: locationId,
        items: input.items,
      },
    })
  );

  for (const requested of input.items) {
    const current = latestItemByLine.get(requested.id);
    if (!current) {
      continue;
    }
    // Relative increments are safe under concurrent fulfillments; the order
    // item quantity trigger rejects any increment beyond the ordered quantity.
    statements.push(
      db
        .update(orderItem)
        .set({
          fulfilledQuantity: sql`${orderItem.fulfilledQuantity} + ${requested.quantity}`,
        })
        .where(eq(orderItem.id, current.id))
    );
  }

  await db.batch([
    ...headerStatements,
    ...fulfillmentStatements,
    ...statements,
  ] as never);

  await refreshOrderFulfillmentStatus(db, storeId, orderId);

  return await getFulfillmentForStore(db, storeId, fulfillmentId);
}

export async function getFulfillmentForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<FulfillmentDTO> {
  const row = await getFulfillmentRow(db, storeId, id);
  const [dto] = await loadFulfillmentDTOs(db, storeId, [row]);
  return dto;
}

export async function listOrderFulfillmentsForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<FulfillmentListResult> {
  await getOrderRow(db, storeId, orderId);

  const rows = await db
    .select()
    .from(fulfillment)
    .where(
      and(
        eq(fulfillment.storeId, storeId),
        eq(fulfillment.orderId, orderId),
        isNull(fulfillment.deletedAt)
      )
    )
    .orderBy(asc(fulfillment.createdAt));

  return { fulfillments: await loadFulfillmentDTOs(db, storeId, rows) };
}

export async function shipFulfillmentForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  body: unknown,
  actorId?: string
): Promise<FulfillmentDTO> {
  const row = await getFulfillmentRow(db, storeId, id);
  if (row.canceledAt) {
    throw new CommerceError("conflict", "Fulfillment is canceled");
  }
  if (row.shippedAt) {
    throw new CommerceError("conflict", "Fulfillment is already shipped");
  }

  const input = parseShipInput(body);
  const now = new Date();
  const itemRows = await loadFulfillmentItems(db, storeId, id);
  const orderItemRows = await loadOrderItemRows(db, storeId, row.orderId);
  const latestByLine = latestItemsByLine(orderItemRows);
  const statements: unknown[] = [];

  for (const item of itemRows) {
    const current = latestByLine.get(item.itemId);
    if (!current) {
      continue;
    }
    statements.push(
      db
        .update(orderItem)
        .set({
          shippedQuantity: sql`${orderItem.shippedQuantity} + ${item.quantity}`,
        })
        .where(eq(orderItem.id, current.id))
    );
  }

  for (const label of input.labels) {
    statements.push(
      db.insert(fulfillmentLabel).values({
        id: newId(ID_PREFIX.fulfillmentLabel),
        storeId,
        fulfillmentId: id,
        trackingNumber: label.trackingNumber,
        trackingUrl: label.trackingUrl ?? null,
        labelUrl: label.labelUrl ?? null,
      })
    );
  }

  statements.push(
    db
      .update(fulfillment)
      .set({
        shippedAt: now,
        markedShippedBy: input.markedShippedBy ?? actorId ?? null,
      })
      .where(and(eq(fulfillment.id, id), eq(fulfillment.storeId, storeId)))
  );

  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "fulfillment.shipped",
      aggregateType: "fulfillment",
      aggregateId: id,
      payload: {
        fulfillment_id: id,
        order_id: row.orderId,
        tracking_numbers: input.labels.map((label) => label.trackingNumber),
      },
    })
  );

  await db.batch(statements as never);

  await refreshOrderFulfillmentStatus(db, storeId, row.orderId);

  return await getFulfillmentForStore(db, storeId, id);
}

export async function deliverFulfillmentForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<FulfillmentDTO> {
  const row = await getFulfillmentRow(db, storeId, id);
  if (row.canceledAt) {
    throw new CommerceError("conflict", "Fulfillment is canceled");
  }
  if (!row.shippedAt) {
    throw new CommerceError(
      "conflict",
      "Fulfillment must be shipped before delivery"
    );
  }
  if (row.deliveredAt) {
    throw new CommerceError("conflict", "Fulfillment is already delivered");
  }

  const itemRows = await loadFulfillmentItems(db, storeId, id);
  const orderItemRows = await loadOrderItemRows(db, storeId, row.orderId);
  const latestByLine = latestItemsByLine(orderItemRows);
  const statements: unknown[] = [];

  for (const item of itemRows) {
    const current = latestByLine.get(item.itemId);
    if (!current) {
      continue;
    }
    statements.push(
      db
        .update(orderItem)
        .set({
          deliveredQuantity: sql`${orderItem.deliveredQuantity} + ${item.quantity}`,
        })
        .where(eq(orderItem.id, current.id))
    );
  }

  statements.push(
    db
      .update(fulfillment)
      .set({ deliveredAt: new Date() })
      .where(and(eq(fulfillment.id, id), eq(fulfillment.storeId, storeId)))
  );

  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "fulfillment.delivered",
      aggregateType: "fulfillment",
      aggregateId: id,
      payload: { fulfillment_id: id, order_id: row.orderId },
    })
  );

  await db.batch(statements as never);

  await refreshOrderFulfillmentStatus(db, storeId, row.orderId);

  return await getFulfillmentForStore(db, storeId, id);
}

export async function cancelFulfillmentForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<FulfillmentDTO> {
  const row = await getFulfillmentRow(db, storeId, id);
  if (row.canceledAt) {
    throw new CommerceError("conflict", "Fulfillment is already canceled");
  }
  if (row.shippedAt || row.deliveredAt) {
    throw new CommerceError(
      "conflict",
      "Fulfillment cannot be canceled after shipping"
    );
  }

  const itemRows = await loadFulfillmentItems(db, storeId, id);
  const orderItemRows = await loadOrderItemRows(db, storeId, row.orderId);
  const latestByLine = latestItemsByLine(orderItemRows);
  const allocations = readAllocations(row.data);
  const statements: unknown[] = [];

  for (const allocation of allocations) {
    statements.push(
      db
        .update(inventoryLevel)
        .set({
          stockedQuantity: sql`${inventoryLevel.stockedQuantity} + ${allocation.quantity}`,
        })
        .where(
          and(
            eq(inventoryLevel.storeId, storeId),
            eq(inventoryLevel.inventoryItemId, allocation.inventory_item_id),
            eq(inventoryLevel.locationId, allocation.location_id),
            isNull(inventoryLevel.deletedAt)
          )
        )
    );
  }

  for (const allocation of allocations) {
    statements.push(
      db.insert(reservationItem).values({
        id: newId(ID_PREFIX.reservationItem),
        storeId,
        inventoryItemId: allocation.inventory_item_id,
        lineItemId: allocation.item_id,
        locationId: allocation.location_id,
        quantity: allocation.quantity,
        allowBackorder: allocation.allow_backorder ?? false,
        metadata: {
          restored_from_fulfillment: id,
          ...(allocation.required_quantity !== undefined
            ? { required_quantity: allocation.required_quantity }
            : {}),
        },
      })
    );
  }

  for (const item of itemRows) {
    const current = latestByLine.get(item.itemId);
    if (!current) {
      continue;
    }
    statements.push(
      db
        .update(orderItem)
        .set({
          fulfilledQuantity: sql`CASE
            WHEN ${orderItem.fulfilledQuantity} > ${item.quantity}
            THEN ${orderItem.fulfilledQuantity} - ${item.quantity}
            ELSE 0
          END`,
        })
        .where(eq(orderItem.id, current.id))
    );
  }

  statements.push(
    db
      .update(fulfillment)
      .set({ canceledAt: new Date() })
      .where(and(eq(fulfillment.id, id), eq(fulfillment.storeId, storeId)))
  );

  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "fulfillment.canceled",
      aggregateType: "fulfillment",
      aggregateId: id,
      payload: { fulfillment_id: id, order_id: row.orderId },
    })
  );

  await db.batch(statements as never);

  await refreshOrderFulfillmentStatus(db, storeId, row.orderId);

  return await getFulfillmentForStore(db, storeId, id);
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

async function loadFulfillmentDTOs(
  db: CommerceDatabase,
  storeId: string,
  rows: (typeof fulfillment.$inferSelect)[]
): Promise<FulfillmentDTO[]> {
  if (rows.length === 0) {
    return [];
  }

  const ids = rows.map((row) => row.id);
  const addressIds = Array.from(
    new Set(
      rows
        .map((row) => row.deliveryAddressId)
        .filter((id): id is string => Boolean(id))
    )
  );

  const [items, labels, addresses] = await Promise.all([
    inChunks(ids, (part) =>
      db
        .select()
        .from(fulfillmentItem)
        .where(
          and(
            eq(fulfillmentItem.storeId, storeId),
            inArray(fulfillmentItem.fulfillmentId, part)
          )
        )
    ),
    inChunks(ids, (part) =>
      db
        .select()
        .from(fulfillmentLabel)
        .where(
          and(
            eq(fulfillmentLabel.storeId, storeId),
            inArray(fulfillmentLabel.fulfillmentId, part)
          )
        )
    ),
    addressIds.length > 0
      ? inChunks(addressIds, (part) =>
          db
            .select()
            .from(fulfillmentAddress)
            .where(
              and(
                eq(fulfillmentAddress.storeId, storeId),
                inArray(fulfillmentAddress.id, part)
              )
            )
        )
      : Promise.resolve([]),
  ]);

  const addressById = new Map(addresses.map((address) => [address.id, address]));

  return rows.map((row) =>
    toFulfillmentDTO(
      row,
      items.filter((item) => item.fulfillmentId === row.id),
      labels.filter((label) => label.fulfillmentId === row.id),
      row.deliveryAddressId
        ? addressById.get(row.deliveryAddressId) ?? null
        : null
    )
  );
}

async function loadShippingOptionDTOs(
  db: CommerceDatabase,
  storeId: string,
  rows: (typeof shippingOption.$inferSelect)[],
  currencyCode: string | null,
  regionId: string | null
): Promise<ShippingOptionDTO[]> {
  if (rows.length === 0) {
    return [];
  }

  const ids = rows.map((row) => row.id);
  const prices = await inChunks(ids, (part) =>
    db
      .select()
      .from(shippingOptionPrice)
      .where(
        and(
          eq(shippingOptionPrice.storeId, storeId),
          inArray(shippingOptionPrice.shippingOptionId, part)
        )
      )
  );

  const pricesByOption = new Map<string, ShippingOptionPriceRow[]>();
  for (const price of prices) {
    const list = pricesByOption.get(price.shippingOptionId) ?? [];
    list.push(price);
    pricesByOption.set(price.shippingOptionId, list);
  }

  const dtos: ShippingOptionDTO[] = [];
  for (const row of rows) {
    const optionPrices = pricesByOption.get(row.id) ?? [];
    let calculatedPrice: CalculatedShippingPriceDTO | null = null;

    if (currencyCode) {
      const price = chooseShippingOptionPrice(
        optionPrices,
        currencyCode,
        regionId
      );
      if (!price) {
        // Store API only lists options that can price the requested currency.
        continue;
      }
      calculatedPrice = {
        calculated_amount: price.amount,
        original_amount: price.amount,
        currency_code: price.currencyCode,
        region_id: price.regionId ?? null,
      };
    }

    dtos.push(toShippingOptionDTO(row, optionPrices, calculatedPrice));
  }

  return dtos;
}

function chooseShippingOptionPrice(
  prices: ShippingOptionPriceRow[],
  currencyCode: string,
  regionId: string | null
): ShippingOptionPriceRow | null {
  if (regionId) {
    const regional = prices.find(
      (price) => price.regionId === regionId && price.currencyCode === currencyCode
    );
    if (regional) {
      return regional;
    }
  }

  return (
    prices.find(
      (price) => price.regionId === null && price.currencyCode === currencyCode
    ) ?? null
  );
}

function zoneMatchesCountry(
  geoZones: Record<string, unknown>[],
  countryCode: string
): boolean {
  const normalized = countryCode.toLowerCase();
  return geoZones.some((zone) => {
    const code =
      typeof zone.country_code === "string"
        ? zone.country_code
        : typeof zone.countryCode === "string"
          ? zone.countryCode
          : null;
    return code?.toLowerCase() === normalized;
  });
}

async function loadVariantInventoryLinks(
  db: CommerceDatabase,
  storeId: string,
  variantIds: (string | null)[]
): Promise<Map<string, VariantInventoryInfo>> {
  const ids = Array.from(
    new Set(
      variantIds.filter((id): id is string => typeof id === "string")
    )
  );
  if (ids.length === 0) {
    return new Map();
  }

  const [variants, links] = await Promise.all([
    inChunks(ids, (part) =>
      db
        .select({
          id: productVariant.id,
          manageInventory: productVariant.manageInventory,
        })
        .from(productVariant)
        .where(
          and(
            eq(productVariant.storeId, storeId),
            inArray(productVariant.id, part)
          )
        )
    ),
    inChunks(ids, (part) =>
      db
        .select({
          variantId: productVariantInventoryItem.variantId,
          inventoryItemId: productVariantInventoryItem.inventoryItemId,
          requiredQuantity: productVariantInventoryItem.requiredQuantity,
        })
        .from(productVariantInventoryItem)
        .innerJoin(
          inventoryItem,
          eq(inventoryItem.id, productVariantInventoryItem.inventoryItemId)
        )
        .innerJoin(
          productVariant,
          eq(productVariant.id, productVariantInventoryItem.variantId)
        )
        .where(
          and(
            eq(productVariant.storeId, storeId),
            inArray(productVariantInventoryItem.variantId, part),
            isNull(inventoryItem.deletedAt)
          )
        )
    ),
  ]);

  const result = new Map<string, VariantInventoryInfo>();
  for (const id of ids) {
    result.set(id, { managesInventory: true, links: [] });
  }
  for (const variant of variants) {
    result.set(variant.id, {
      managesInventory: variant.manageInventory,
      links: [],
    });
  }
  for (const link of links) {
    const entry = result.get(link.variantId);
    if (entry) {
      entry.links.push({
        inventoryItemId: link.inventoryItemId,
        requiredQuantity: link.requiredQuantity,
      });
    }
  }

  return result;
}

function latestItemsByLine(
  rows: (typeof orderItem.$inferSelect)[]
): Map<string, typeof orderItem.$inferSelect> {
  const latest = new Map<string, typeof orderItem.$inferSelect>();
  for (const row of rows) {
    const current = latest.get(row.itemId);
    if (!current || row.version > current.version) {
      latest.set(row.itemId, row);
    }
  }
  return latest;
}

/**
 * Recomputes the order status from committed rows after a fulfillment change.
 * Doing this after the batch avoids regressions caused by stale pre-batch
 * counters when two fulfillments for the same order interleave.
 */
async function refreshOrderFulfillmentStatus(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<void> {
  const [lines, itemRows] = await Promise.all([
    db
      .select()
      .from(orderLineItem)
      .where(
        and(
          eq(orderLineItem.storeId, storeId),
          eq(orderLineItem.orderId, orderId)
        )
      ),
    db
      .select()
      .from(orderItem)
      .where(
        and(eq(orderItem.storeId, storeId), eq(orderItem.orderId, orderId))
      ),
  ]);

  await db
    .update(order)
    .set({
      fulfillmentStatus: computeOrderFulfillmentStatus(lines, itemRows, []),
    })
    .where(and(eq(order.id, orderId), eq(order.storeId, storeId)));
}

function computeOrderFulfillmentStatus(
  lines: (typeof orderLineItem.$inferSelect)[],
  itemRows: (typeof orderItem.$inferSelect)[],
  overrides: { id: string; quantity: number; shipped?: boolean; delivered?: boolean }[]
): OrderFulfillmentStatus {
  const latest = latestItemsByLine(itemRows);
  const overrideById = new Map(overrides.map((override) => [override.id, override]));

  let total = 0;
  let fulfilled = 0;
  let shipped = 0;
  let delivered = 0;

  for (const line of lines) {
    const current = latest.get(line.id);
    const override = overrideById.get(line.id);
    const baseFulfilled = current?.fulfilledQuantity ?? 0;
    const baseShipped = current?.shippedQuantity ?? 0;
    const baseDelivered = current?.deliveredQuantity ?? 0;

    const lineFulfilled = Math.min(
      line.quantity,
      Math.max(0, baseFulfilled + (override?.quantity ?? 0))
    );
    const lineShipped = Math.min(
      line.quantity,
      Math.max(
        0,
        baseShipped + (override?.shipped ? override.quantity : 0)
      )
    );
    const lineDelivered = Math.min(
      line.quantity,
      Math.max(
        0,
        baseDelivered + (override?.delivered ? override.quantity : 0)
      )
    );

    total += line.quantity;
    fulfilled += lineFulfilled;
    shipped += lineShipped;
    delivered += lineDelivered;
  }

  if (total > 0 && delivered >= total) {
    return "delivered";
  }
  if (delivered > 0) {
    return "partially_delivered";
  }
  if (total > 0 && shipped >= total) {
    return "shipped";
  }
  if (shipped > 0) {
    return "partially_shipped";
  }
  if (total > 0 && fulfilled >= total) {
    return "fulfilled";
  }
  if (fulfilled > 0) {
    return "partially_fulfilled";
  }
  return "not_fulfilled";
}

async function assertStockForConsumption(
  db: CommerceDatabase,
  storeId: string,
  consumption: Map<string, { reservation: ReservationRow; quantity: number }>
): Promise<void> {
  const required = new Map<
    string,
    { inventoryItemId: string; locationId: string; quantity: number }
  >();

  for (const { reservation, quantity } of consumption.values()) {
    if (reservation.allowBackorder) {
      continue;
    }
    const key = `${reservation.inventoryItemId}:${reservation.locationId}`;
    const current = required.get(key);
    if (current) {
      current.quantity += quantity;
    } else {
      required.set(key, {
        inventoryItemId: reservation.inventoryItemId,
        locationId: reservation.locationId,
        quantity,
      });
    }
  }

  for (const entry of required.values()) {
    const [level] = await db
      .select()
      .from(inventoryLevel)
      .where(
        and(
          eq(inventoryLevel.storeId, storeId),
          eq(inventoryLevel.inventoryItemId, entry.inventoryItemId),
          eq(inventoryLevel.locationId, entry.locationId),
          isNull(inventoryLevel.deletedAt)
        )
      )
      .limit(1);

    if (!level || level.stockedQuantity < entry.quantity) {
      throw new CommerceError(
        "conflict",
        "Insufficient stocked quantity to fulfill item"
      );
    }
  }
}

function readAllocations(data: Record<string, unknown> | null): InventoryAllocation[] {
  if (!data) {
    return [];
  }
  const value = data.inventory_allocations;
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (entry): entry is InventoryAllocation =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as InventoryAllocation).item_id === "string" &&
      typeof (entry as InventoryAllocation).inventory_item_id === "string" &&
      typeof (entry as InventoryAllocation).location_id === "string" &&
      typeof (entry as InventoryAllocation).quantity === "number"
  );
}

async function getFulfillmentRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(fulfillment)
    .where(
      and(
        eq(fulfillment.id, id),
        eq(fulfillment.storeId, storeId),
        isNull(fulfillment.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Fulfillment not found");
  }

  return row;
}

async function loadFulfillmentItems(
  db: CommerceDatabase,
  storeId: string,
  fulfillmentId: string
) {
  return await db
    .select()
    .from(fulfillmentItem)
    .where(
      and(
        eq(fulfillmentItem.storeId, storeId),
        eq(fulfillmentItem.fulfillmentId, fulfillmentId)
      )
    );
}

async function loadOrderItemRows(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
) {
  return await db
    .select()
    .from(orderItem)
    .where(
      and(eq(orderItem.storeId, storeId), eq(orderItem.orderId, orderId))
    );
}

async function getOrderRow(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
) {
  const [row] = await db
    .select()
    .from(order)
    .where(
      and(
        eq(order.id, orderId),
        eq(order.storeId, storeId),
        isNull(order.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Order not found");
  }

  return row;
}

async function getFulfillmentSetRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(fulfillmentSet)
    .where(
      and(
        eq(fulfillmentSet.id, id),
        eq(fulfillmentSet.storeId, storeId),
        isNull(fulfillmentSet.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Fulfillment set not found");
  }

  return row;
}

async function getServiceZoneRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(serviceZone)
    .where(
      and(
        eq(serviceZone.id, id),
        eq(serviceZone.storeId, storeId),
        isNull(serviceZone.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Service zone not found");
  }

  return row;
}

async function getShippingProfileRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(shippingProfile)
    .where(
      and(
        eq(shippingProfile.id, id),
        eq(shippingProfile.storeId, storeId),
        isNull(shippingProfile.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Shipping profile not found");
  }

  return row;
}

async function getShippingOptionTypeRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(shippingOptionType)
    .where(
      and(
        eq(shippingOptionType.id, id),
        eq(shippingOptionType.storeId, storeId),
        isNull(shippingOptionType.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Shipping option type not found");
  }

  return row;
}

async function getShippingOptionRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(shippingOption)
    .where(
      and(
        eq(shippingOption.id, id),
        eq(shippingOption.storeId, storeId),
        isNull(shippingOption.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Shipping option not found");
  }

  return row;
}

async function assertShippingOptionReferences(
  db: CommerceDatabase,
  storeId: string,
  input: {
    serviceZoneId?: string;
    shippingProfileId?: string;
    shippingOptionTypeId?: string;
  }
): Promise<void> {
  if (input.serviceZoneId) {
    await getServiceZoneRow(db, storeId, input.serviceZoneId);
  }
  if (input.shippingProfileId) {
    await getShippingProfileRow(db, storeId, input.shippingProfileId);
  }
  if (input.shippingOptionTypeId) {
    await getShippingOptionTypeRow(db, storeId, input.shippingOptionTypeId);
  }
}

function throwTranslateUnique(error: unknown, message: string): never {
  if (isUniqueViolation(error)) {
    throw new CommerceError("duplicate_error", message);
  }
  throw error;
}

// ---------------------------------------------------------------------------
// input parsing
// ---------------------------------------------------------------------------

function parseFulfillmentSetInput(input: unknown): {
  name: string;
  type: string;
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const metadata = optionalMetadata(body);
  return {
    name: requiredString(body, "name", { maxLength: 120 }),
    type: optionalString(body, "type", { maxLength: 60 }) ?? "shipping",
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseServiceZoneInput(input: unknown): {
  name: string;
  fulfillmentSetId: string;
  geoZones?: Record<string, unknown>[];
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const geoZones = body.geo_zones;
  if (
    geoZones !== undefined &&
    (!Array.isArray(geoZones) ||
      geoZones.some((zone) => typeof zone !== "object" || zone === null))
  ) {
    throw new CommerceError(
      "invalid_data",
      "geo_zones must be an array of objects"
    );
  }
  const metadata = optionalMetadata(body);

  return {
    name: requiredString(body, "name", { maxLength: 120 }),
    fulfillmentSetId: requiredString(body, "fulfillment_set_id", {
      maxLength: 64,
    }),
    ...(geoZones !== undefined
      ? { geoZones: geoZones as Record<string, unknown>[] }
      : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseShippingProfileInput(input: unknown): {
  name: string;
  type: string;
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const metadata = optionalMetadata(body);
  return {
    name: requiredString(body, "name", { maxLength: 120 }),
    type: optionalString(body, "type", { maxLength: 60 }) ?? "default",
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseShippingOptionTypeInput(input: unknown): {
  label: string;
  code: string;
  description?: string;
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const description = optionalString(body, "description", { maxLength: 500 });
  const metadata = optionalMetadata(body);
  return {
    label: requiredString(body, "label", { maxLength: 120 }),
    code: requiredString(body, "code", { maxLength: 60 }),
    ...(description !== undefined ? { description } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseShippingOptionInput(
  input: unknown,
  requireName: boolean
): {
  name?: string;
  priceType?: "flat" | "calculated";
  data?: Record<string, unknown>;
  serviceZoneId?: string;
  shippingProfileId?: string;
  providerId?: string;
  shippingOptionTypeId?: string;
  metadata?: Record<string, unknown>;
  prices?: { currencyCode: string; regionId?: string; amount: number }[];
} {
  const body = expectObject(input);
  const name = requireName
    ? requiredString(body, "name", { maxLength: 120 })
    : optionalString(body, "name", { maxLength: 120 });
  const priceType = optionalEnum(body, "price_type", [
    "flat",
    "calculated",
  ] as const);
  const data =
    body.data !== undefined ? expectObject(body.data, "data") : undefined;
  const serviceZoneId = optionalString(body, "service_zone_id", {
    maxLength: 64,
  });
  const shippingProfileId = optionalString(body, "shipping_profile_id", {
    maxLength: 64,
  });
  const providerId = optionalString(body, "provider_id", { maxLength: 64 });
  const shippingOptionTypeId = optionalString(
    body,
    "shipping_option_type_id",
    { maxLength: 64 }
  );
  const metadata = optionalMetadata(body);

  let prices:
    | { currencyCode: string; regionId?: string; amount: number }[]
    | undefined;
  if (body.prices !== undefined) {
    if (!Array.isArray(body.prices)) {
      throw new CommerceError("invalid_data", "prices must be an array");
    }
    prices = body.prices.map((raw, index) => {
      const price = expectObject(raw, `prices[${index}]`);
      const amount = optionalNumber(price, "amount");
      if (amount === undefined || !Number.isInteger(amount) || amount < 0) {
        throw new CommerceError(
          "invalid_data",
          `prices[${index}].amount must be a non-negative integer in minor units`
        );
      }
      const regionId = optionalString(price, "region_id", { maxLength: 64 });
      return {
        currencyCode: requiredString(price, "currency_code", { maxLength: 3 }),
        ...(regionId !== undefined ? { regionId } : {}),
        amount,
      };
    });
  }

  return {
    ...(name !== undefined ? { name } : {}),
    ...(priceType !== undefined ? { priceType } : {}),
    ...(data !== undefined ? { data } : {}),
    ...(serviceZoneId !== undefined ? { serviceZoneId } : {}),
    ...(shippingProfileId !== undefined ? { shippingProfileId } : {}),
    ...(providerId !== undefined ? { providerId } : {}),
    ...(shippingOptionTypeId !== undefined ? { shippingOptionTypeId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(prices !== undefined ? { prices } : {}),
  };
}

function parseCreateFulfillmentInput(input: unknown): {
  items: FulfillmentInputItem[];
  labels: {
    trackingNumber: string;
    trackingUrl?: string;
    labelUrl?: string;
  }[];
  locationId?: string;
  shippingOptionId?: string;
  providerId?: string;
  requiresShipping: boolean;
  data?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  deliveryAddress?: Record<string, string | undefined>;
} {
  const body = expectObject(input);
  if (!Array.isArray(body.items) || body.items.length === 0) {
    throw new CommerceError(
      "invalid_data",
      "items must be a non-empty array"
    );
  }

  const seen = new Set<string>();
  const items = body.items.map((raw, index) => {
    const item = expectObject(raw, `items[${index}]`);
    const id = requiredString(item, "id", { maxLength: 64 });
    const quantity = optionalNumber(item, "quantity");
    if (
      quantity === undefined ||
      !Number.isInteger(quantity) ||
      quantity <= 0
    ) {
      throw new CommerceError(
        "invalid_data",
        `items[${index}].quantity must be a positive integer`
      );
    }
    if (seen.has(id)) {
      throw new CommerceError("invalid_data", `Duplicate item: ${id}`);
    }
    seen.add(id);
    return { id, quantity };
  });

  const labels: {
    trackingNumber: string;
    trackingUrl?: string;
    labelUrl?: string;
  }[] = [];
  if (body.labels !== undefined) {
    if (!Array.isArray(body.labels)) {
      throw new CommerceError("invalid_data", "labels must be an array");
    }
    for (const [index, raw] of body.labels.entries()) {
      const label = expectObject(raw, `labels[${index}]`);
      labels.push({
        trackingNumber: requiredString(label, "tracking_number", {
          maxLength: 200,
        }),
        ...(optionalString(label, "tracking_url", { maxLength: 500 }) !==
        undefined
          ? {
              trackingUrl: optionalString(label, "tracking_url", {
                maxLength: 500,
              }),
            }
          : {}),
        ...(optionalString(label, "label_url", { maxLength: 500 }) !== undefined
          ? {
              labelUrl: optionalString(label, "label_url", { maxLength: 500 }),
            }
          : {}),
      });
    }
  }

  let deliveryAddress: Record<string, string | undefined> | undefined;
  if (body.delivery_address !== undefined) {
    const raw = expectObject(body.delivery_address, "delivery_address");
    deliveryAddress = {
      company: optionalString(raw, "company", { maxLength: 120 }),
      firstName: optionalString(raw, "first_name", { maxLength: 120 }),
      lastName: optionalString(raw, "last_name", { maxLength: 120 }),
      address1: optionalString(raw, "address_1", { maxLength: 200 }),
      address2: optionalString(raw, "address_2", { maxLength: 200 }),
      city: optionalString(raw, "city", { maxLength: 120 }),
      countryCode: optionalString(raw, "country_code", { maxLength: 2 }),
      province: optionalString(raw, "province", { maxLength: 120 }),
      postalCode: optionalString(raw, "postal_code", { maxLength: 40 }),
      phone: optionalString(raw, "phone", { maxLength: 40 }),
    };
  }

  return {
    items,
    labels,
    ...(optionalString(body, "location_id", { maxLength: 64 }) !== undefined
      ? { locationId: optionalString(body, "location_id", { maxLength: 64 }) }
      : {}),
    ...(optionalString(body, "shipping_option_id", { maxLength: 64 }) !==
    undefined
      ? {
          shippingOptionId: optionalString(body, "shipping_option_id", {
            maxLength: 64,
          }),
        }
      : {}),
    ...(optionalString(body, "provider_id", { maxLength: 64 }) !== undefined
      ? { providerId: optionalString(body, "provider_id", { maxLength: 64 }) }
      : {}),
    requiresShipping: optionalBoolean(body, "requires_shipping") ?? true,
    ...(body.data !== undefined
      ? { data: expectObject(body.data, "data") }
      : {}),
    ...(optionalMetadata(body) !== undefined
      ? { metadata: optionalMetadata(body) }
      : {}),
    ...(deliveryAddress !== undefined ? { deliveryAddress } : {}),
  };
}

function parseShipInput(input: unknown): {
  labels: {
    trackingNumber: string;
    trackingUrl?: string;
    labelUrl?: string;
  }[];
  markedShippedBy?: string;
} {
  const body = expectObject(input);
  const labels: {
    trackingNumber: string;
    trackingUrl?: string;
    labelUrl?: string;
  }[] = [];

  if (body.labels !== undefined) {
    if (!Array.isArray(body.labels)) {
      throw new CommerceError("invalid_data", "labels must be an array");
    }
    for (const [index, raw] of body.labels.entries()) {
      const label = expectObject(raw, `labels[${index}]`);
      labels.push({
        trackingNumber: requiredString(label, "tracking_number", {
          maxLength: 200,
        }),
        ...(optionalString(label, "tracking_url", { maxLength: 500 }) !==
        undefined
          ? {
              trackingUrl: optionalString(label, "tracking_url", {
                maxLength: 500,
              }),
            }
          : {}),
        ...(optionalString(label, "label_url", { maxLength: 500 }) !== undefined
          ? {
              labelUrl: optionalString(label, "label_url", { maxLength: 500 }),
            }
          : {}),
      });
    }
  } else if (body.tracking_numbers !== undefined) {
    if (
      !Array.isArray(body.tracking_numbers) ||
      body.tracking_numbers.some((value) => typeof value !== "string")
    ) {
      throw new CommerceError(
        "invalid_data",
        "tracking_numbers must be an array of strings"
      );
    }
    for (const trackingNumber of body.tracking_numbers) {
      labels.push({ trackingNumber: trackingNumber.trim() });
    }
  }

  if (labels.length === 0) {
    throw new CommerceError(
      "invalid_data",
      "labels or tracking_numbers are required"
    );
  }

  return {
    labels,
    ...(optionalString(body, "marked_shipped_by", { maxLength: 120 }) !==
    undefined
      ? {
          markedShippedBy: optionalString(body, "marked_shipped_by", {
            maxLength: 120,
          }),
        }
      : {}),
  };
}
