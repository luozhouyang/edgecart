import { and, asc, count, desc, eq, isNull, like, ne, or } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  CommerceError,
  isUniqueViolation,
  ID_PREFIX,
  newId,
  mergeMetadata,
  slugify,
  toProductCollectionDTO,
  productCollection,
  outboxEvent,
} from "@edgecart/commerce-core";
import {
  abortIfPreviousUpdateMissed,
  assertUpdatedAtFresh,
  nextUpdatedAt,
  rethrowUpdateCasError,
} from "./_cas";
import type { ListParams, CommerceDatabase } from "@edgecart/commerce-core";
import { loadPublicMetafields } from "@edgecart/commerce-sales";
import type { ProductCollectionDTO } from "@edgecart/contract";
import type {
  CreateCollectionInput,
  UpdateCollectionInput,
} from "@edgecart/api-schemas";

export interface CollectionListResult {
  collections: ProductCollectionDTO[];
  count: number;
}

export async function listCollectionsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { handle?: string; externalId?: string } = {}
): Promise<CollectionListResult> {
  const conditions: SQL[] = [
    eq(productCollection.storeId, storeId),
    isNull(productCollection.deletedAt),
  ];

  if (params.q) {
    const pattern = `%${params.q}%`;
    const filter = or(
      like(productCollection.title, pattern),
      like(productCollection.handle, pattern)
    );
    if (filter) {
      conditions.push(filter);
    }
  }

  if (filters.handle) {
    conditions.push(eq(productCollection.handle, filters.handle));
  }
  if (filters.externalId) {
    conditions.push(eq(productCollection.externalId, filters.externalId));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(productCollection)
    .where(where);

  const orderColumn =
    params.order?.field === "title"
      ? productCollection.title
      : params.order?.field === "handle"
        ? productCollection.handle
        : productCollection.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(productCollection)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const metafields = await loadPublicMetafields(
    db,
    storeId,
    "collection",
    rows.map((row) => row.id)
  );

  return {
    collections: rows.map((row) =>
      toProductCollectionDTO(row, metafields.get(row.id) ?? {})
    ),
    count: Number(value),
  };
}

export async function getCollectionById(
  db: CommerceDatabase,
  storeId: string,
  collectionId: string
): Promise<ProductCollectionDTO> {
  const [row] = await db
    .select()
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
    throw new CommerceError("not_found", "Collection not found");
  }

  const metafields = await loadPublicMetafields(db, storeId, "collection", [
    collectionId,
  ]);

  return toProductCollectionDTO(row, metafields.get(collectionId) ?? {});
}

export async function createCollectionForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreateCollectionInput
): Promise<ProductCollectionDTO> {
  const { title, handle: requestedHandle, externalId, metadata } = input;
  const handle = await resolveCollectionHandle(
    db,
    storeId,
    title,
    requestedHandle
  );
  const collectionId = newId(ID_PREFIX.productCollection);

  try {
    await db.insert(productCollection).values({
      id: collectionId,
      storeId,
      title,
      handle,
      externalId: externalId ?? null,
      metadata: metadata ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A collection with this handle already exists"
      );
    }
    throw error;
  }

  return await getCollectionById(db, storeId, collectionId);
}

export async function updateCollectionForStore(
  db: CommerceDatabase,
  storeId: string,
  collectionId: string,
  input: UpdateCollectionInput
): Promise<ProductCollectionDTO> {
  const current = await getCollectionById(db, storeId, collectionId);
  assertUpdatedAtFresh(
    input.updatedAt,
    current.updatedAt,
    "Collection changed concurrently; refresh and retry"
  );

  if (input.handle && input.handle !== current.handle) {
    const [existing] = await db
      .select({ id: productCollection.id })
      .from(productCollection)
      .where(
        and(
          eq(productCollection.storeId, storeId),
          eq(productCollection.handle, input.handle),
          ne(productCollection.id, collectionId),
          isNull(productCollection.deletedAt)
        )
      )
      .limit(1);

    if (existing) {
      throw new CommerceError(
        "duplicate_error",
        `Collection handle "${input.handle}" already exists`
      );
    }
  }

  const set: Partial<typeof productCollection.$inferInsert> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.handle !== undefined) set.handle = input.handle;
  if (input.externalId !== undefined) set.externalId = input.externalId;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  if (Object.keys(set).length > 0) {
    set.updatedAt = nextUpdatedAt(current.updatedAt);
    try {
      await db.batch([
        db
          .update(productCollection)
          .set(set)
          .where(
            and(
              eq(productCollection.id, collectionId),
              eq(productCollection.storeId, storeId),
              eq(productCollection.updatedAt, new Date(current.updatedAt))
            )
          ),
        abortIfPreviousUpdateMissed(db),
        db.insert(outboxEvent).values({
          id: newId(ID_PREFIX.outboxEvent),
          storeId,
          eventType: "collection.updated",
          aggregateType: "collection",
          aggregateId: collectionId,
          payload: {
            id: collectionId,
            title: set.title ?? current.title,
            handle: set.handle ?? current.handle,
          },
        }),
      ]);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CommerceError(
          "duplicate_error",
          "A collection with this handle already exists"
        );
      }
      rethrowUpdateCasError(
        error,
        "Collection changed concurrently; refresh and retry"
      );
    }
  }

  return await getCollectionById(db, storeId, collectionId);
}

export async function deleteCollectionForStore(
  db: CommerceDatabase,
  storeId: string,
  collectionId: string
): Promise<string> {
  await getCollectionById(db, storeId, collectionId);

  await db
    .update(productCollection)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(productCollection.id, collectionId),
        eq(productCollection.storeId, storeId)
      )
    );

  return collectionId;
}

async function resolveCollectionHandle(
  db: CommerceDatabase,
  storeId: string,
  title: string,
  requestedHandle?: string
): Promise<string> {
  const explicit = requestedHandle?.trim();
  let handle = explicit || slugify(title) || "collection";

  const [existing] = await db
    .select({ id: productCollection.id })
    .from(productCollection)
    .where(
      and(
        eq(productCollection.storeId, storeId),
        eq(productCollection.handle, handle),
        isNull(productCollection.deletedAt)
      )
    )
    .limit(1);

  if (existing) {
    if (explicit) {
      throw new CommerceError(
        "duplicate_error",
        `Collection handle "${handle}" already exists`
      );
    }
    handle = `${handle}-${newId("col").slice(-6).toLowerCase()}`;
  }

  return handle;
}
