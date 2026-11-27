import {
  orderItem,
  orderLineItem,
  order,
  inventoryLevel,
  CommerceError,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, OrderFulfillmentStatus } from "@edgecart/commerce-core";
import { and, eq, isNull } from "drizzle-orm";

export interface InventoryAllocation {
  item_id: string;
  inventory_item_id: string;
  location_id: string;
  /** Inventory-component units, not ordered units. */
  quantity: number;
  allow_backorder?: boolean;
  /** Component units required per ordered unit at fulfillment time. */
  required_quantity?: number;
}

export interface ReservationRow {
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

export function latestItemsByLine(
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
export async function refreshOrderFulfillmentStatus(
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

export async function assertStockForConsumption(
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

export function readAllocations(data: Record<string, unknown> | null): InventoryAllocation[] {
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
