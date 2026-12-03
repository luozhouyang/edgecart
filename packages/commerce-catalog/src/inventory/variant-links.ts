import {
  productVariant,
  CommerceError,
  productVariantInventoryItem,
  inChunks,
  inventoryItem,
  toInventoryItemDTO,
  requiredString,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  ProductVariantInventoryItemDTO,
  InventoryItemDTO,
} from "@edgecart/commerce-core";
import { and, eq, isNull, inArray } from "drizzle-orm";
import { assertInventoryItem, loadLevelsByItemIds, parseQuantity } from "./_shared";
import { assertRequestObject } from "../_request";

// ---------------------------------------------------------------------------
// Variant <-> inventory item links
// ---------------------------------------------------------------------------

export async function linkVariantInventoryItem(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  variantId: string,
  body: VariantInventoryLinkRequest
): Promise<ProductVariantInventoryItemDTO> {
  const input = parseVariantInventoryLinkInput(body);

  const [variant] = await db
    .select({ id: productVariant.id })
    .from(productVariant)
    .where(
      and(
        eq(productVariant.id, variantId),
        eq(productVariant.storeId, storeId),
        eq(productVariant.productId, productId),
        isNull(productVariant.deletedAt)
      )
    )
    .limit(1);

  if (!variant) {
    throw new CommerceError("not_found", "Variant not found");
  }

  await assertInventoryItem(db, storeId, input.inventoryItemId);

  const [existing] = await db
    .select()
    .from(productVariantInventoryItem)
    .where(
      and(
        eq(productVariantInventoryItem.variantId, variantId),
        eq(
          productVariantInventoryItem.inventoryItemId,
          input.inventoryItemId
        )
      )
    )
    .limit(1);

  if (existing) {
    await db
      .update(productVariantInventoryItem)
      .set({ requiredQuantity: input.requiredQuantity })
      .where(
        and(
          eq(productVariantInventoryItem.variantId, variantId),
          eq(
            productVariantInventoryItem.inventoryItemId,
            input.inventoryItemId
          )
        )
      );
  } else {
    await db.insert(productVariantInventoryItem).values({
      variantId,
      inventoryItemId: input.inventoryItemId,
      requiredQuantity: input.requiredQuantity,
    });
  }

  const items = await loadInventoryItemsByIds(db, storeId, [
    input.inventoryItemId,
  ]);

  return {
    variant_id: variantId,
    inventory_item_id: input.inventoryItemId,
    required_quantity: input.requiredQuantity,
    inventory_item: items.get(input.inventoryItemId) ?? null,
  };
}

export async function unlinkVariantInventoryItem(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  variantId: string,
  inventoryItemId: string
): Promise<string> {
  const [variant] = await db
    .select({ id: productVariant.id })
    .from(productVariant)
    .where(
      and(
        eq(productVariant.id, variantId),
        eq(productVariant.storeId, storeId),
        eq(productVariant.productId, productId),
        isNull(productVariant.deletedAt)
      )
    )
    .limit(1);

  if (!variant) {
    throw new CommerceError("not_found", "Variant not found");
  }

  const [link] = await db
    .select()
    .from(productVariantInventoryItem)
    .where(
      and(
        eq(productVariantInventoryItem.variantId, variantId),
        eq(productVariantInventoryItem.inventoryItemId, inventoryItemId)
      )
    )
    .limit(1);

  if (!link) {
    throw new CommerceError("not_found", "Inventory item link not found");
  }

  await db
    .delete(productVariantInventoryItem)
    .where(
      and(
        eq(productVariantInventoryItem.variantId, variantId),
        eq(productVariantInventoryItem.inventoryItemId, inventoryItemId)
      )
    );

  return inventoryItemId;
}

/**
 * Batch helper used by the catalog DTO loader.
 */
export async function loadVariantInventoryItems(
  db: CommerceDatabase,
  storeId: string,
  variantIds: string[]
): Promise<Map<string, ProductVariantInventoryItemDTO[]>> {
  const result = new Map<string, ProductVariantInventoryItemDTO[]>();
  if (variantIds.length === 0) {
    return result;
  }

  const links = await inChunks(variantIds, (part) =>
    db
      .select()
      .from(productVariantInventoryItem)
      .where(inArray(productVariantInventoryItem.variantId, part))
  );

  if (links.length === 0) {
    return result;
  }

  const items = await loadInventoryItemsByIds(
    db,
    storeId,
    Array.from(new Set(links.map((link) => link.inventoryItemId)))
  );

  for (const link of links) {
    const list = result.get(link.variantId) ?? [];
    list.push({
      variant_id: link.variantId,
      inventory_item_id: link.inventoryItemId,
      required_quantity: link.requiredQuantity,
      inventory_item: items.get(link.inventoryItemId) ?? null,
    });
    result.set(link.variantId, list);
  }

  return result;
}

async function loadInventoryItemsByIds(
  db: CommerceDatabase,
  storeId: string,
  itemIds: string[]
): Promise<Map<string, InventoryItemDTO>> {
  const result = new Map<string, InventoryItemDTO>();
  if (itemIds.length === 0) {
    return result;
  }

  const rows = await inChunks(itemIds, (part) =>
    db
      .select()
      .from(inventoryItem)
      .where(
        and(
          eq(inventoryItem.storeId, storeId),
          inArray(inventoryItem.id, part),
          isNull(inventoryItem.deletedAt)
        )
      )
  );

  const levels = await loadLevelsByItemIds(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  for (const row of rows) {
    result.set(
      row.id,
      toInventoryItemDTO(row, levels.get(row.id) ?? [])
    );
  }

  return result;
}

/** API body linking a variant to an inventory item. Untrusted fields. */
export interface VariantInventoryLinkRequest {
  inventory_item_id?: string;
  required_quantity?: number;
}

interface VariantInventoryLinkInput {
  inventoryItemId: string;
  requiredQuantity: number;
}

function parseVariantInventoryLinkInput(
  input: VariantInventoryLinkRequest
): VariantInventoryLinkInput {
  assertRequestObject(input);
  return {
    inventoryItemId: requiredString(input, "inventory_item_id", {
      maxLength: 64,
    }),
    requiredQuantity:
      input.required_quantity === undefined
        ? 1
        : (parseQuantity(input, "required_quantity", false, 1) as number),
  };
}
