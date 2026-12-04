import {
  fulfillment,
  orderItem,
  orderLineItem,
  inChunks,
  productVariant,
  productVariantInventoryItem,
  inventoryItem,
  inventoryLevel,
  orderReturn,
  orderReturnItem,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { Metadata, MetadataValue } from "@edgecart/contract";
import { and, eq, isNull, sql, inArray } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { loadLatestOrderItems } from "./_shared";

type InventoryAllocation = {
  item_id: string;
  inventory_item_id: string;
  location_id: string;
  /** Component units consumed by the fulfillment. */
  quantity: number;
  required_quantity?: number;
};

interface LineComponentRequirements {
  managesInventory: boolean;
  components: Map<string, number>;
}

// ---------------------------------------------------------------------------
// inventory restock
// ---------------------------------------------------------------------------

export async function loadAllocationsByLine(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<Map<string, InventoryAllocation[]>> {
  const fulfillments = await db
    .select()
    .from(fulfillment)
    .where(
      and(
        eq(fulfillment.storeId, storeId),
        eq(fulfillment.orderId, orderId),
        isNull(fulfillment.deletedAt),
        isNull(fulfillment.canceledAt)
      )
    );

  const map = new Map<string, InventoryAllocation[]>();
  for (const row of fulfillments) {
    for (const allocation of readAllocations(row.data)) {
      const list = map.get(allocation.item_id) ?? [];
      list.push(allocation);
      map.set(allocation.item_id, list);
    }
  }
  return map;
}

interface ReceiveContext {
  latestOrderItems: Map<string, typeof orderItem.$inferSelect>;
  priorReceived: Map<string, number>;
  allocations: Map<string, InventoryAllocation[]>;
  requirements: Map<string, LineComponentRequirements>;
}

export async function loadReceiveContext(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<ReceiveContext> {
  const [latestOrderItems, priorReceived, allocations, requirements] =
    await Promise.all([
      loadLatestOrderItems(db, storeId, orderId),
      loadReceivedByLine(db, storeId, orderId),
      loadAllocationsByLine(db, storeId, orderId),
      loadComponentRequirements(db, storeId, orderId),
    ]);

  return { latestOrderItems, priorReceived, allocations, requirements };
}

export function enqueueReceivedUnitStatements(
  db: CommerceDatabase,
  statements: BatchItem<"sqlite">[],
  storeId: string,
  context: ReceiveContext,
  itemId: string,
  quantity: number,
  damaged: number
): void {
  if (quantity <= 0) {
    return;
  }

  const orderItemRow = context.latestOrderItems.get(itemId);
  if (orderItemRow) {
    statements.push(
      db
        .update(orderItem)
        .set({
          returnReceivedQuantity: sql`${orderItem.returnReceivedQuantity} + ${quantity}`,
        })
        .where(eq(orderItem.id, orderItemRow.id))
    );
  }

  enqueueRestock(
    db,
    statements,
    storeId,
    itemId,
    quantity,
    damaged,
    context.priorReceived.get(itemId) ?? 0,
    context.allocations,
    context.requirements
  );
}

/**
 * Resolves, per order line, the inventory components and how many component
 * units each ordered unit consumes. Restocking a returned unit must credit
 * those component units instead of treating the line quantity as stock.
 */
export async function loadComponentRequirements(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<Map<string, LineComponentRequirements>> {
  const lines = await db
    .select({ id: orderLineItem.id, variantId: orderLineItem.variantId })
    .from(orderLineItem)
    .where(
      and(
        eq(orderLineItem.storeId, storeId),
        eq(orderLineItem.orderId, orderId)
      )
    );

  const variantIds = Array.from(
    new Set(
      lines
        .map((line) => line.variantId)
        .filter((id): id is string => Boolean(id))
    )
  );

  const [variants, links] = await Promise.all([
    variantIds.length > 0
      ? inChunks(variantIds, (part) =>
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
        )
      : Promise.resolve([]),
    variantIds.length > 0
      ? inChunks(variantIds, (part) =>
          db
            .select({
              variantId: productVariantInventoryItem.variantId,
              inventoryItemId:
                productVariantInventoryItem.inventoryItemId,
              requiredQuantity:
                productVariantInventoryItem.requiredQuantity,
            })
            .from(productVariantInventoryItem)
            .innerJoin(
              inventoryItem,
              eq(
                inventoryItem.id,
                productVariantInventoryItem.inventoryItemId
              )
            )
            .where(
              and(
                inArray(productVariantInventoryItem.variantId, part),
                isNull(inventoryItem.deletedAt)
              )
            )
        )
      : Promise.resolve([]),
  ]);

  const managesByVariant = new Map(
    variants.map((variant) => [variant.id, variant.manageInventory])
  );
  const componentsByVariant = new Map<string, Map<string, number>>();
  for (const link of links) {
    const components =
      componentsByVariant.get(link.variantId) ??
      new Map<string, number>();
    components.set(link.inventoryItemId, link.requiredQuantity);
    componentsByVariant.set(link.variantId, components);
  }

  const result = new Map<string, LineComponentRequirements>();
  for (const line of lines) {
    const components =
      (line.variantId
        ? componentsByVariant.get(line.variantId)
        : undefined) ?? new Map<string, number>();
    result.set(line.id, {
      managesInventory:
        line.variantId
          ? (managesByVariant.get(line.variantId) ?? true)
          : true,
      components,
    });
  }

  return result;
}

export function enqueueRestock(
  db: CommerceDatabase,
  statements: BatchItem<"sqlite">[],
  storeId: string,
  lineId: string,
  receivedUnits: number,
  damagedUnits: number,
  priorReceivedUnits: number,
  allocations: Map<string, InventoryAllocation[]>,
  requirements: Map<string, LineComponentRequirements>
): void {
  const rows = allocations.get(lineId) ?? [];
  if (rows.length === 0) {
    return;
  }

  const requirement = requirements.get(lineId);
  let components = requirement?.components;
  if (!components || components.size === 0) {
    // Legacy fulfillments predate the component metadata; fall back to the
    // per-unit requirement recorded on the allocation when present.
    components = new Map<string, number>();
    for (const row of rows) {
      if (!components.has(row.inventory_item_id)) {
        components.set(row.inventory_item_id, row.required_quantity ?? 1);
      }
    }
  }

  const restockUnits = Math.max(0, receivedUnits - damagedUnits);

  for (const [inventoryItemId, perUnit] of components) {
    if (perUnit <= 0) {
      continue;
    }
    let skip = priorReceivedUnits * perUnit;
    let remaining = restockUnits * perUnit;

    for (const allocation of rows) {
      if (remaining <= 0) {
        break;
      }
      if (allocation.inventory_item_id !== inventoryItemId) {
        continue;
      }

      const skipped = Math.min(skip, allocation.quantity);
      skip -= skipped;
      const available = allocation.quantity - skipped;
      if (available <= 0) {
        continue;
      }

      const restock = Math.min(remaining, available);
      statements.push(
        db
          .update(inventoryLevel)
          .set({
            stockedQuantity: sql`${inventoryLevel.stockedQuantity} + ${restock}`,
          })
          .where(
            and(
              eq(inventoryLevel.storeId, storeId),
              eq(
                inventoryLevel.inventoryItemId,
                allocation.inventory_item_id
              ),
              eq(inventoryLevel.locationId, allocation.location_id),
              isNull(inventoryLevel.deletedAt)
            )
          )
      );
      remaining -= restock;
    }
  }
}

export async function loadReceivedByLine(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<Map<string, number>> {
  const returns = await db
    .select({ id: orderReturn.id })
    .from(orderReturn)
    .where(
      and(eq(orderReturn.storeId, storeId), eq(orderReturn.orderId, orderId))
    );

  if (returns.length === 0) {
    return new Map();
  }

  const items = await inChunks(
    returns.map((row) => row.id),
    (part) =>
      db
        .select()
        .from(orderReturnItem)
        .where(
          and(
            eq(orderReturnItem.storeId, storeId),
            inArray(orderReturnItem.returnId, part)
          )
        )
  );

  const map = new Map<string, number>();
  for (const item of items) {
    map.set(
      item.itemId,
      (map.get(item.itemId) ?? 0) + item.receivedQuantity
    );
  }
  return map;
}

function isInventoryAllocation(
  entry: MetadataValue
): entry is InventoryAllocation {
  return (
    typeof entry === "object" &&
    entry !== null &&
    !Array.isArray(entry) &&
    typeof entry.item_id === "string" &&
    typeof entry.inventory_item_id === "string" &&
    typeof entry.location_id === "string" &&
    typeof entry.quantity === "number"
  );
}

function readAllocations(data: Metadata | null): InventoryAllocation[] {
  if (!data || !Array.isArray(data.inventory_allocations)) {
    return [];
  }
  return data.inventory_allocations.filter(isInventoryAllocation);
}
