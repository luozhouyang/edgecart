import {
  and,
  asc,
  count,
  desc,
  eq,
  isNull,
  like,
  ne,
  or,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  CommerceError,
  isUniqueViolation,
  ID_PREFIX,
  newId,
  mergeMetadata,
  slugify,
  optionalBoolean,
  optionalMetadata,
  optionalNumber,
  optionalString,
  requiredString,
  toProductCategoryDTO,
  productCategory,
} from "@edgecart/commerce-core";
import type {
  Metadata,
  ListParams,
  CommerceDatabase,
  ProductCategoryDTO,
} from "@edgecart/commerce-core";
import { assertRequestObject } from "./_request";

export interface CategoryListResult {
  categories: ProductCategoryDTO[];
  count: number;
}

export interface CategoryListFilters {
  parentId?: string;
  isActive?: boolean;
  isInternal?: boolean;
}

export async function listCategoriesForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: CategoryListFilters = {}
): Promise<CategoryListResult> {
  const conditions: SQL[] = [
    eq(productCategory.storeId, storeId),
    isNull(productCategory.deletedAt),
  ];

  if (params.q) {
    const pattern = `%${params.q}%`;
    const filter = or(
      like(productCategory.name, pattern),
      like(productCategory.handle, pattern)
    );
    if (filter) {
      conditions.push(filter);
    }
  }

  if (filters.parentId) {
    conditions.push(eq(productCategory.parentCategoryId, filters.parentId));
  }
  if (filters.isActive !== undefined) {
    conditions.push(eq(productCategory.isActive, filters.isActive));
  }
  if (filters.isInternal !== undefined) {
    conditions.push(eq(productCategory.isInternal, filters.isInternal));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(productCategory)
    .where(where);

  const orderColumn =
    params.order?.field === "name"
      ? productCategory.name
      : params.order?.field === "handle"
        ? productCategory.handle
        : params.order?.field === "rank"
          ? productCategory.rank
          : productCategory.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(productCategory)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  return {
    categories: rows.map(toProductCategoryDTO),
    count: Number(value),
  };
}

export async function getCategoryById(
  db: CommerceDatabase,
  storeId: string,
  categoryId: string
): Promise<ProductCategoryDTO> {
  const [row] = await db
    .select()
    .from(productCategory)
    .where(
      and(
        eq(productCategory.id, categoryId),
        eq(productCategory.storeId, storeId),
        isNull(productCategory.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Category not found");
  }

  return toProductCategoryDTO(row);
}

export async function createCategoryForStore(
  db: CommerceDatabase,
  storeId: string,
  body: CreateCategoryRequest
): Promise<ProductCategoryDTO> {
  const input = parseCreateCategoryInput(body);
  const handle = await resolveCategoryHandle(
    db,
    storeId,
    input.name,
    input.handle
  );

  const parent = input.parentId
    ? await getCategoryById(db, storeId, input.parentId)
    : null;

  const categoryId = newId(ID_PREFIX.productCategory);
  const mpath = parent
    ? `${parent.mpath ?? parent.id}.${categoryId}`
    : categoryId;

  try {
    await db.insert(productCategory).values({
      id: categoryId,
      storeId,
      name: input.name,
      description: input.description ?? null,
      handle,
      mpath,
      isActive: input.isActive,
      isInternal: input.isInternal,
      rank: input.rank,
      externalId: input.externalId ?? null,
      parentCategoryId: parent?.id ?? null,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A category with this handle already exists"
      );
    }
    throw error;
  }

  return await getCategoryById(db, storeId, categoryId);
}

export async function updateCategoryForStore(
  db: CommerceDatabase,
  storeId: string,
  categoryId: string,
  body: UpdateCategoryRequest
): Promise<ProductCategoryDTO> {
  const current = await getCategoryById(db, storeId, categoryId);
  const input = parseUpdateCategoryInput(body);

  if (input.handle && input.handle !== current.handle) {
    const [existing] = await db
      .select({ id: productCategory.id })
      .from(productCategory)
      .where(
        and(
          eq(productCategory.storeId, storeId),
          eq(productCategory.handle, input.handle),
          ne(productCategory.id, categoryId),
          isNull(productCategory.deletedAt)
        )
      )
      .limit(1);

    if (existing) {
      throw new CommerceError(
        "duplicate_error",
        `Category handle "${input.handle}" already exists`
      );
    }
  }

  const set: Partial<typeof productCategory.$inferInsert> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.handle !== undefined) set.handle = input.handle;
  if (input.description !== undefined) set.description = input.description;
  if (input.isActive !== undefined) set.isActive = input.isActive;
  if (input.isInternal !== undefined) set.isInternal = input.isInternal;
  if (input.rank !== undefined) set.rank = input.rank;
  if (input.externalId !== undefined) set.externalId = input.externalId;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  const statements: BatchItem<"sqlite">[] = [];

  if (input.parentId !== undefined && input.parentId !== current.parent_category_id) {
    const parent = input.parentId
      ? await getCategoryById(db, storeId, input.parentId)
      : null;

    if (parent) {
      await assertNoCycle(db, storeId, categoryId, parent.id);
    }

    const oldMpath = current.mpath ?? current.id;
    const newMpath = parent
      ? `${parent.mpath ?? parent.id}.${categoryId}`
      : categoryId;

    set.parentCategoryId = parent?.id ?? null;
    set.mpath = newMpath;

    if (oldMpath !== newMpath) {
      const descendants = await db
        .select()
        .from(productCategory)
        .where(
          and(
            eq(productCategory.storeId, storeId),
            like(productCategory.mpath, `${oldMpath}.%`),
            isNull(productCategory.deletedAt)
          )
        );

      for (const descendant of descendants) {
        const suffix = (descendant.mpath ?? "").slice(oldMpath.length);
        statements.push(
          db
            .update(productCategory)
            .set({ mpath: `${newMpath}${suffix}` })
            .where(
              and(
                eq(productCategory.id, descendant.id),
                eq(productCategory.storeId, storeId)
              )
            )
        );
      }
    }
  }

  if (Object.keys(set).length > 0) {
    statements.push(
      db
        .update(productCategory)
        .set(set)
        .where(
          and(
            eq(productCategory.id, categoryId),
            eq(productCategory.storeId, storeId)
          )
        )
    );
  }

  if (statements.length > 0) {
    try {
      const [firstStatement, ...restStatements] = statements;
      await db.batch([firstStatement, ...restStatements]);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CommerceError(
          "duplicate_error",
          "A category with this handle already exists"
        );
      }
      throw error;
    }
  }

  return await getCategoryById(db, storeId, categoryId);
}

export async function deleteCategoryForStore(
  db: CommerceDatabase,
  storeId: string,
  categoryId: string
): Promise<string> {
  await getCategoryById(db, storeId, categoryId);

  const [child] = await db
    .select({ id: productCategory.id })
    .from(productCategory)
    .where(
      and(
        eq(productCategory.storeId, storeId),
        eq(productCategory.parentCategoryId, categoryId),
        isNull(productCategory.deletedAt)
      )
    )
    .limit(1);

  if (child) {
    throw new CommerceError(
      "conflict",
      "Cannot delete a category that still has child categories"
    );
  }

  await db
    .update(productCategory)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(productCategory.id, categoryId),
        eq(productCategory.storeId, storeId)
      )
    );

  return categoryId;
}

async function assertNoCycle(
  db: CommerceDatabase,
  storeId: string,
  categoryId: string,
  parentId: string
): Promise<void> {
  if (parentId === categoryId) {
    throw new CommerceError(
      "invalid_data",
      "A category cannot be its own parent"
    );
  }

  const visited = new Set<string>();
  let cursor: string | null = parentId;

  while (cursor) {
    if (cursor === categoryId) {
      throw new CommerceError(
        "invalid_data",
        "Category parent would create a cycle"
      );
    }
    if (visited.has(cursor)) {
      break;
    }
    visited.add(cursor);

    const [row] = await db
      .select({ parentId: productCategory.parentCategoryId })
      .from(productCategory)
      .where(
        and(
          eq(productCategory.id, cursor),
          eq(productCategory.storeId, storeId),
          isNull(productCategory.deletedAt)
        )
      )
      .limit(1);

    cursor = row?.parentId ?? null;
  }
}

async function resolveCategoryHandle(
  db: CommerceDatabase,
  storeId: string,
  name: string,
  requestedHandle?: string
): Promise<string> {
  const explicit = requestedHandle?.trim();
  let handle = explicit || slugify(name) || "category";

  const [existing] = await db
    .select({ id: productCategory.id })
    .from(productCategory)
    .where(
      and(
        eq(productCategory.storeId, storeId),
        eq(productCategory.handle, handle),
        isNull(productCategory.deletedAt)
      )
    )
    .limit(1);

  if (existing) {
    if (explicit) {
      throw new CommerceError(
        "duplicate_error",
        `Category handle "${handle}" already exists`
      );
    }
    handle = `${handle}-${newId("c").slice(-6).toLowerCase()}`;
  }

  return handle;
}

/** API body of `POST /categories`. All fields are untrusted and optional. */
export interface CreateCategoryRequest {
  name?: string;
  handle?: string;
  description?: string;
  parent_category_id?: string;
  is_active?: boolean;
  is_internal?: boolean;
  rank?: number;
  external_id?: string;
  metadata?: Metadata;
}

/** API body of `POST /categories/:id`. All fields are untrusted and optional. */
export interface UpdateCategoryRequest {
  name?: string;
  handle?: string;
  description?: string | null;
  parent_category_id?: string | null;
  is_active?: boolean;
  is_internal?: boolean;
  rank?: number;
  external_id?: string | null;
  metadata?: Metadata;
}

interface CreateCategoryInput {
  name: string;
  handle?: string;
  description?: string;
  parentId?: string;
  isActive: boolean;
  isInternal: boolean;
  rank: number;
  externalId?: string;
  metadata?: Metadata;
}

interface UpdateCategoryInput {
  name?: string;
  handle?: string;
  description?: string | null;
  parentId?: string | null;
  isActive?: boolean;
  isInternal?: boolean;
  rank?: number;
  externalId?: string | null;
  metadata?: Metadata;
}

function parseCreateCategoryInput(
  input: CreateCategoryRequest
): CreateCategoryInput {
  assertRequestObject(input);
  const name = requiredString(input, "name", { maxLength: 200 });
  const handle = normalizeHandle(
    optionalString(input, "handle", { maxLength: 80 })
  );
  const description = optionalString(input, "description");
  const parentId = optionalString(input, "parent_category_id", {
    maxLength: 64,
  });
  const externalId = optionalString(input, "external_id", { maxLength: 100 });
  const metadata = optionalMetadata(input, "metadata");

  return {
    name,
    ...(handle !== undefined ? { handle } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(parentId !== undefined ? { parentId } : {}),
    isActive: optionalBoolean(input, "is_active") ?? true,
    isInternal: optionalBoolean(input, "is_internal") ?? false,
    rank: optionalNumber(input, "rank") ?? 0,
    ...(externalId !== undefined ? { externalId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseUpdateCategoryInput(
  input: UpdateCategoryRequest
): UpdateCategoryInput {
  assertRequestObject(input);
  const result: UpdateCategoryInput = {};

  const name = optionalString(input, "name", { maxLength: 200 });
  if (name !== undefined && name === "") {
    throw new CommerceError("invalid_data", "name must be a non-empty string");
  }
  if (name !== undefined) result.name = name;

  const handle = normalizeHandle(
    optionalString(input, "handle", { maxLength: 80 })
  );
  if (handle !== undefined) result.handle = handle;

  if (input.description !== undefined) {
    result.description =
      input.description === null || input.description === ""
        ? null
        : (optionalString(input, "description") ?? null);
  }

  if (input.parent_category_id !== undefined) {
    result.parentId =
      input.parent_category_id === null || input.parent_category_id === ""
        ? null
        : (optionalString(input, "parent_category_id", { maxLength: 64 }) ??
          null);
  }

  if (input.is_active !== undefined)
    result.isActive = optionalBoolean(input, "is_active");
  if (input.is_internal !== undefined)
    result.isInternal = optionalBoolean(input, "is_internal");
  if (input.rank !== undefined) result.rank = optionalNumber(input, "rank");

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
