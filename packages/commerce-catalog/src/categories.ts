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
  toProductCategoryDTO,
  productCategory,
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
import type { ProductCategoryDTO } from "@edgecart/contract";
import type {
  CreateCategoryInput,
  UpdateCategoryInput,
} from "@edgecart/api-schemas";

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

  const metafields = await loadPublicMetafields(
    db,
    storeId,
    "category",
    rows.map((row) => row.id)
  );

  return {
    categories: rows.map((row) =>
      toProductCategoryDTO(row, metafields.get(row.id) ?? {})
    ),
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

  const metafields = await loadPublicMetafields(db, storeId, "category", [
    categoryId,
  ]);

  return toProductCategoryDTO(row, metafields.get(categoryId) ?? {});
}

export async function createCategoryForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreateCategoryInput
): Promise<ProductCategoryDTO> {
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
  input: UpdateCategoryInput
): Promise<ProductCategoryDTO> {
  const current = await getCategoryById(db, storeId, categoryId);
  assertUpdatedAtFresh(
    input.updatedAt,
    current.updatedAt,
    "Category changed concurrently; refresh and retry"
  );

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

  if (input.parentId !== undefined && input.parentId !== current.parentCategoryId) {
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
    set.updatedAt = nextUpdatedAt(current.updatedAt);
    statements.push(
      db
        .update(productCategory)
        .set(set)
        .where(
          and(
            eq(productCategory.id, categoryId),
            eq(productCategory.storeId, storeId),
            eq(productCategory.updatedAt, new Date(current.updatedAt))
          )
        ),
      abortIfPreviousUpdateMissed(db),
      db.insert(outboxEvent).values({
        id: newId(ID_PREFIX.outboxEvent),
        storeId,
        eventType: "category.updated",
        aggregateType: "category",
        aggregateId: categoryId,
        payload: {
          id: categoryId,
          name: set.name ?? current.name,
          handle: set.handle ?? current.handle,
          is_active: set.isActive ?? current.isActive,
          is_internal: set.isInternal ?? current.isInternal,
          parent_category_id:
            set.parentCategoryId !== undefined
              ? set.parentCategoryId
              : current.parentCategoryId,
        },
      })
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
      rethrowUpdateCasError(
        error,
        "Category changed concurrently; refresh and retry"
      );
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
