import {
  product,
  productVariant,
  CommerceError,
  productVariantInventoryItem,
  inChunks,
  inventoryItem,
  toInventoryItemDTO,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type {
  InventoryItemVariantDTO,
  ProductVariantInventoryItemDTO,
  InventoryItemDTO,
} from "@edgecart/contract";
import type { VariantInventoryLinkInput } from "@edgecart/api-schemas";
import { and, asc, eq, isNull, inArray } from "drizzle-orm";
import { assertInventoryItem, loadLevelsByItemIds } from "./_shared";

// ---------------------------------------------------------------------------
// Variant <-> inventory item links
// ---------------------------------------------------------------------------

export async function linkVariantInventoryItem(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  variantId: string,
  input: VariantInventoryLinkInput
): Promise<ProductVariantInventoryItemDTO> {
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
    variantId: variantId,
    inventoryItemId: input.inventoryItemId,
    requiredQuantity: input.requiredQuantity,
    inventoryItem: items.get(input.inventoryItemId) ?? null,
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
 * Reverse lookup: the products and variants linked to one inventory item.
 * The inventory item is checked first so an item from another store is a
 * 404 rather than an empty list.
 */
export async function listVariantsForInventoryItemForStore(
  db: CommerceDatabase,
  storeId: string,
  inventoryItemId: string
): Promise<InventoryItemVariantDTO[]> {
  const [item] = await db
    .select({ id: inventoryItem.id })
    .from(inventoryItem)
    .where(
      and(
        eq(inventoryItem.id, inventoryItemId),
        eq(inventoryItem.storeId, storeId),
        isNull(inventoryItem.deletedAt)
      )
    )
    .limit(1);

  if (!item) {
    throw new CommerceError("not_found", "Inventory item not found");
  }

  return await db
    .select({
      variantId: productVariant.id,
      productId: productVariant.productId,
      productTitle: product.title,
      variantTitle: productVariant.title,
      sku: productVariant.sku,
      requiredQuantity: productVariantInventoryItem.requiredQuantity,
    })
    .from(productVariantInventoryItem)
    .innerJoin(
      productVariant,
      eq(productVariant.id, productVariantInventoryItem.variantId)
    )
    .innerJoin(product, eq(product.id, productVariant.productId))
    .where(
      and(
        eq(productVariantInventoryItem.inventoryItemId, inventoryItemId),
        eq(productVariant.storeId, storeId),
        eq(product.storeId, storeId),
        isNull(productVariant.deletedAt),
        isNull(product.deletedAt)
      )
    )
    .orderBy(
      asc(product.title),
      asc(productVariant.title),
      asc(productVariant.id)
    );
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
      variantId: link.variantId,
      inventoryItemId: link.inventoryItemId,
      requiredQuantity: link.requiredQuantity,
      inventoryItem: items.get(link.inventoryItemId) ?? null,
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
