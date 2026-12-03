import { and, asc, count, desc, eq, isNull, like, ne, or } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  CommerceError,
  isUniqueViolation,
  ID_PREFIX,
  newId,
  mergeMetadata,
  slugify,
  optionalMetadata,
  optionalString,
  requiredString,
  toProductCollectionDTO,
  productCollection,
} from "@edgecart/commerce-core";
import type {
  Metadata,
  ListParams,
  CommerceDatabase,
  ProductCollectionDTO,
} from "@edgecart/commerce-core";
import { assertRequestObject } from "./_request";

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

  return {
    collections: rows.map(toProductCollectionDTO),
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

  return toProductCollectionDTO(row);
}

export async function createCollectionForStore(
  db: CommerceDatabase,
  storeId: string,
  body: CreateCollectionRequest
): Promise<ProductCollectionDTO> {
  const { title, handle: requestedHandle, externalId, metadata } =
    parseCreateCollectionInput(body);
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
  body: UpdateCollectionRequest
): Promise<ProductCollectionDTO> {
  const current = await getCollectionById(db, storeId, collectionId);
  const input = parseUpdateCollectionInput(body);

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
    try {
      await db
        .update(productCollection)
        .set(set)
        .where(
          and(
            eq(productCollection.id, collectionId),
            eq(productCollection.storeId, storeId)
          )
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CommerceError(
          "duplicate_error",
          "A collection with this handle already exists"
        );
      }
      throw error;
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

/** API body of `POST /collections`. All fields are untrusted and optional. */
export interface CreateCollectionRequest {
  title?: string;
  handle?: string;
  external_id?: string;
  metadata?: Metadata;
}

/** API body of `POST /collections/:id`. All fields are untrusted and optional. */
export interface UpdateCollectionRequest {
  title?: string;
  handle?: string;
  external_id?: string | null;
  metadata?: Metadata;
}

function parseCreateCollectionInput(input: CreateCollectionRequest): {
  title: string;
  handle?: string;
  externalId?: string;
  metadata?: Metadata;
} {
  assertRequestObject(input);
  const title = requiredString(input, "title", { maxLength: 200 });
  const handle = normalizeHandle(
    optionalString(input, "handle", { maxLength: 80 })
  );
  const externalId = optionalString(input, "external_id", { maxLength: 100 });
  const metadata = optionalMetadata(input, "metadata");

  return {
    title,
    ...(handle !== undefined ? { handle } : {}),
    ...(externalId !== undefined ? { externalId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseUpdateCollectionInput(input: UpdateCollectionRequest): {
  title?: string;
  handle?: string;
  externalId?: string | null;
  metadata?: Metadata;
} {
  assertRequestObject(input);
  const result: {
    title?: string;
    handle?: string;
    externalId?: string | null;
    metadata?: Metadata;
  } = {};

  const title = optionalString(input, "title", { maxLength: 200 });
  if (title !== undefined) {
    if (title === "") {
      throw new CommerceError(
        "invalid_data",
        "title must be a non-empty string"
      );
    }
    result.title = title;
  }

  const handle = normalizeHandle(
    optionalString(input, "handle", { maxLength: 80 })
  );
  if (handle !== undefined) result.handle = handle;

  if (input.external_id !== undefined) {
    result.externalId =
      input.external_id === null || input.external_id === ""
        ? null
        : (optionalString(input, "external_id", { maxLength: 100 }) ?? null);
  }

  if (input.metadata !== undefined) {
    const metadata = optionalMetadata(input, "metadata");
    if (metadata !== undefined) result.metadata = metadata;
  }

  return result;
}

function normalizeHandle(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const handle = slugify(value);
  if (!handle) {
    throw new CommerceError(
      "invalid_data",
      "handle must contain at least one letter or number"
    );
  }
  return handle;
}
