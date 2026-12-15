import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  chunk,
  isMetafieldPublicOwnerType,
  metafield,
  metafieldDefinition,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  MetafieldOwnerType,
} from "@edgecart/commerce-core";

/**
 * Loads public, non-deleted metafield values for owners in one store.
 *
 * Results are keyed by owner id, with each value addressable by
 * `namespace.key`. Only definitions marked `storefrontVisibility = "public"`
 * are returned; private values never leave the database through this helper.
 */
export async function loadPublicMetafields(
  db: CommerceDatabase,
  storeId: string,
  ownerType: MetafieldOwnerType,
  ownerIds: readonly string[]
): Promise<Map<string, Record<string, unknown>>> {
  const result = new Map<string, Record<string, unknown>>();
  if (ownerIds.length === 0 || !isMetafieldPublicOwnerType(ownerType)) {
    return result;
  }

  const uniqueIds = Array.from(new Set(ownerIds));
  for (const part of chunk(uniqueIds)) {
    const rows = await db
      .select({
        ownerId: metafield.ownerId,
        namespace: metafieldDefinition.namespace,
        key: metafieldDefinition.key,
        value: metafield.value,
      })
      .from(metafield)
      .innerJoin(
        metafieldDefinition,
        eq(metafieldDefinition.id, metafield.definitionId)
      )
      .where(
        and(
          eq(metafield.storeId, storeId),
          eq(metafield.ownerType, ownerType),
          inArray(metafield.ownerId, part),
          isNull(metafield.deletedAt),
          eq(metafieldDefinition.storeId, storeId),
          eq(metafieldDefinition.ownerType, ownerType),
          eq(metafieldDefinition.storefrontVisibility, "public"),
          isNull(metafieldDefinition.deletedAt)
        )
      );

    for (const row of rows) {
      const current = result.get(row.ownerId) ?? {};
      current[`${row.namespace}.${row.key}`] = row.value;
      result.set(row.ownerId, current);
    }
  }

  return result;
}
