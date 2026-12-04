import {
  slugify,
  product,
  CommerceError,
  newId,
  productType,
  productCollection,
  inChunks,
  productCategory,
  salesChannel,
  productTag,
  ID_PREFIX,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import { and, eq, isNull, inArray } from "drizzle-orm";
import { unique } from "./_shared";

export async function resolveProductHandle(
  db: CommerceDatabase,
  storeId: string,
  title: string,
  requestedHandle?: string
): Promise<string> {
  const explicit = requestedHandle?.trim();
  let handle = explicit || slugify(title) || "product";

  const [existing] = await db
    .select({ id: product.id })
    .from(product)
    .where(
      and(
        eq(product.storeId, storeId),
        eq(product.handle, handle),
        isNull(product.deletedAt)
      )
    )
    .limit(1);

  if (existing) {
    if (explicit) {
      throw new CommerceError(
        "duplicate_error",
        `Product handle "${handle}" already exists`
      );
    }
    handle = `${handle}-${newId("p").slice(-6).toLowerCase()}`;
  }

  return handle;
}

export async function assertTypeAndCollection(
  db: CommerceDatabase,
  storeId: string,
  typeId?: string,
  collectionId?: string
): Promise<void> {
  if (typeId) {
    const [row] = await db
      .select({ id: productType.id })
      .from(productType)
      .where(
        and(
          eq(productType.id, typeId),
          eq(productType.storeId, storeId),
          isNull(productType.deletedAt)
        )
      )
      .limit(1);
    if (!row) {
      throw new CommerceError("invalid_data", "Unknown product type");
    }
  }

  if (collectionId) {
    const [row] = await db
      .select({ id: productCollection.id })
      .from(productCollection)
      .where(
        and(
          eq(productCollection.id, collectionId),
          eq(productCollection.storeId, storeId),
          isNull(productCollection.deletedAt)
        )
      )
      .limit(1);
    if (!row) {
      throw new CommerceError("invalid_data", "Unknown product collection");
    }
  }
}

export async function assertCategories(
  db: CommerceDatabase,
  storeId: string,
  categoryIds: string[]
): Promise<void> {
  const ids = unique(categoryIds);
  if (ids.length === 0) return;

  const rows = await inChunks(ids, (part) =>
    db
      .select({ id: productCategory.id })
      .from(productCategory)
      .where(
        and(
          eq(productCategory.storeId, storeId),
          inArray(productCategory.id, part),
          isNull(productCategory.deletedAt)
        )
      )
  );

  if (rows.length !== ids.length) {
    throw new CommerceError("invalid_data", "Unknown product category");
  }
}

export async function assertSalesChannels(
  db: CommerceDatabase,
  storeId: string,
  salesChannelIds: string[]
): Promise<void> {
  const ids = unique(salesChannelIds);
  if (ids.length === 0) return;

  const rows = await inChunks(ids, (part) =>
    db
      .select({ id: salesChannel.id })
      .from(salesChannel)
      .where(
        and(
          eq(salesChannel.storeId, storeId),
          inArray(salesChannel.id, part),
          isNull(salesChannel.deletedAt)
        )
      )
  );

  if (rows.length !== ids.length) {
    throw new CommerceError("invalid_data", "Unknown sales channel");
  }
}

export async function resolveTagRecords(
  db: CommerceDatabase,
  storeId: string,
  values: string[]
): Promise<{ id: string; value: string; created: boolean }[]> {
  const uniqueValues = unique(values);
  if (uniqueValues.length === 0) return [];

  const existing = await inChunks(uniqueValues, (part) =>
    db
      .select()
      .from(productTag)
      .where(
        and(
          eq(productTag.storeId, storeId),
          inArray(productTag.value, part),
          isNull(productTag.deletedAt)
        )
      )
  );

  const byValue = new Map(existing.map((row) => [row.value, row.id]));

  return uniqueValues.map((value) => {
    const id = byValue.get(value);
    if (id) {
      return { id, value, created: false };
    }
    return { id: newId(ID_PREFIX.productTag), value, created: true };
  });
}
