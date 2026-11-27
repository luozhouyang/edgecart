import {
  CommerceError,
  shippingOption,
  stockLocation,
  inChunks,
  orderLineItem,
  orderItem,
  newId,
  ID_PREFIX,
  fulfillmentAddress,
  orderAddress,
  reservationItem,
  inventoryLevel,
  fulfillment,
  fulfillmentItem,
  fulfillmentLabel,
  toFulfillmentDTO,
  productVariant,
  productVariantInventoryItem,
  inventoryItem,
  order,
  expectObject,
  requiredString,
  optionalNumber,
  optionalString,
  optionalBoolean,
  optionalMetadata,
} from "@edgecart/commerce-core";
import type { FulfillmentDTO, CommerceDatabase } from "@edgecart/commerce-core";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { and, eq, isNull, inArray, asc, sql } from "drizzle-orm";
import {
  latestItemsByLine,
  assertStockForConsumption,
  refreshOrderFulfillmentStatus,
  readAllocations,
} from "./status";
import type { InventoryAllocation, ReservationRow } from "./status";

export interface FulfillmentListResult {
  fulfillments: FulfillmentDTO[];
}

interface FulfillmentInputItem {
  id: string;
  quantity: number;
}

interface VariantInventoryInfo {
  managesInventory: boolean;
  links: { inventoryItemId: string; requiredQuantity: number }[];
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
