import {
  product,
  productCategoryProduct,
  productSalesChannel,
  toProductDTO,
  CommerceError,
  chunk,
  newId,
  ID_PREFIX,
  productOption,
  productOptionValue,
  productVariant,
  productVariantOption,
  productImage,
  productTag,
  productTags,
  isUniqueViolation,
  mergeMetadata,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, ListParams } from "@edgecart/commerce-core";
import type { ProductDTO, ProductStatus } from "@edgecart/contract";
import type { CreateProductInput, UpdateProductInput } from "@edgecart/api-schemas";
import {
  eq,
  isNull,
  inArray,
  and,
  count,
  asc,
  desc,
  sql,
  ne,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { loadProductRelations } from "./_hydrate";
import type { ProductPricingContext } from "./_hydrate";
import {
  resolveProductHandle,
  assertTypeAndCollection,
  assertCategories,
  assertSalesChannels,
  resolveTagRecords,
} from "./_inputs";
import { buildProductLocaleSearchDocStatements } from "./search";

export interface ProductListResult {
  products: ProductDTO[];
  count: number;
}

export interface ProductListFilters {
  status?: ProductStatus;
  handle?: string;
  typeId?: string;
  collectionId?: string;
  categoryId?: string;
  externalId?: string;
  /**
   * Storefront scope: keep only products linked to at least one of these
   * sales channels. `undefined` means no channel restriction (admin reads);
   * an empty array means nothing is visible, matching Medusa's requirement
   * that a storefront product belongs to a channel.
   */
  salesChannelIds?: readonly string[];
  extra?: SQL[];
  /**
   * Storefront locale used to search localized documents before falling back
   * to the base index. Empty or undefined always searches base documents;
   * admin callers never pass a locale.
   */
  locale?: string;
}

/**
 * Converts a Drizzle SQLite batch item into a raw D1 prepared statement so
 * it can share one atomic D1 batch with raw search-index maintenance SQL.
 */
function toD1PreparedStatement(
  db: CommerceDatabase,
  statement: BatchItem<"sqlite">
): D1PreparedStatement {
  const query = (
    statement as unknown as {
      toSQL(): { sql: string; params: unknown[] };
    }
  ).toSQL();
  const prepared = db.$client.prepare(query.sql);
  return query.params.length > 0
    ? prepared.bind(...query.params)
    : prepared;
}

function productOrderColumn(field: string | undefined) {
  switch (field) {
    case "title":
      return product.title;
    case "handle":
      return product.handle;
    case "status":
      return product.status;
    case "updated_at":
      return product.updatedAt;
    default:
      return product.createdAt;
  }
}

/**
 * Turn free text into a safe FTS5 MATCH expression. Only letters, numbers and
 * underscores survive, so FTS operators and quotes in user input cannot
 * change the query shape. The last token is a prefix match ("shir" finds
 * "shirt") for incremental search as the shopper types.
 */
function toFtsMatchQuery(value: string): string | null {
  const tokens = (value.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])
    .slice(0, 10)
    .map((token) => token.slice(0, 64));
  if (tokens.length === 0) {
    return null;
  }
  return tokens
    .map((token, index) =>
      index === tokens.length - 1 && token.length >= 2
        ? `"${token}"*`
        : `"${token}"`
    )
    .join(" AND ");
}

export async function listProductsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: ProductListFilters = {},
  pricingContext?: ProductPricingContext,
  locale?: string
): Promise<ProductListResult> {
  const activeLocale = (locale ?? filters.locale)?.trim() || undefined;
  const conditions: SQL[] = [
    eq(product.storeId, storeId),
    isNull(product.deletedAt),
  ];

  const match = params.q ? toFtsMatchQuery(params.q) : null;
  if (params.q && !match) {
    conditions.push(sql`1 = 0`);
  }

  if (filters.status) {
    conditions.push(eq(product.status, filters.status));
  }
  if (filters.handle) {
    conditions.push(eq(product.handle, filters.handle));
  }
  if (filters.typeId) {
    conditions.push(eq(product.typeId, filters.typeId));
  }
  if (filters.collectionId) {
    conditions.push(eq(product.collectionId, filters.collectionId));
  }
  if (filters.categoryId) {
    // A subquery keeps the statement well below D1's bound-parameter limit
    // even when a category contains thousands of products.
    conditions.push(
      inArray(
        product.id,
        db
          .select({ id: productCategoryProduct.productId })
          .from(productCategoryProduct)
          .where(eq(productCategoryProduct.categoryId, filters.categoryId))
      )
    );
  }
  if (filters.salesChannelIds !== undefined) {
    if (filters.salesChannelIds.length === 0) {
      return { products: [], count: 0 };
    }

    conditions.push(
      inArray(
        product.id,
        db
          .select({ id: productSalesChannel.productId })
          .from(productSalesChannel)
          .where(productSalesChannelCondition(filters.salesChannelIds))
      )
    );
  }
  if (filters.externalId) {
    conditions.push(eq(product.externalId, filters.externalId));
  }
  if (filters.extra?.length) {
    conditions.push(...filters.extra);
  }

  const orderColumn = productOrderColumn(params.order?.field);
  const ascending = params.order?.direction === "asc";
  const orderDirection = ascending ? asc(orderColumn) : desc(orderColumn);

  // Storefront queries with a locale try the localized index first. Only an
  // empty filtered result falls back to the base index; pagination past the
  // end of localized matches still reports the localized count.
  if (match && activeLocale) {
    const localizedCondition = sql`${product.id} IN (
      SELECT d.product_id
      FROM product_search_localized
      JOIN product_search_doc d ON d.id = product_search_localized.rowid
      WHERE product_search_localized MATCH ${match}
        AND d.locale = ${activeLocale}
        AND d.store_id = ${storeId}
    )`;
    const localizedWhere = and(...conditions, localizedCondition);
    const [{ value: localizedCount }] = await db
      .select({ value: count() })
      .from(product)
      .where(localizedWhere);

    const localizedTotal = Number(localizedCount);
    if (localizedTotal > 0) {
      const ranked = await db.all<{ id: string }>(sql`
        SELECT product.id AS id
        FROM product_search_localized
        JOIN product_search_doc d ON d.id = product_search_localized.rowid
        JOIN product ON product.id = d.product_id
        WHERE product_search_localized MATCH ${match}
          AND d.locale = ${activeLocale}
          AND d.store_id = ${storeId}
          AND ${sql.join(conditions, sql` AND `)}
        ORDER BY bm25(product_search_localized) ASC,
          ${orderColumn} ${ascending ? sql`ASC` : sql`DESC`}
        LIMIT ${params.limit}
        OFFSET ${params.offset}
      `);

      const ids = ranked.map((row) => row.id);
      if (ids.length === 0) {
        return { products: [], count: localizedTotal };
      }

      // Bind the whole page of ranked ids as one JSON parameter expanded by
      // json_each, keeping the hydration query well below D1's bound-parameter
      // ceiling regardless of page size. Re-apply the visible-scope predicates
      // so a concurrent soft delete/status/filter change between the ranked
      // query and hydration cannot leak an invisible row.
      const visibleConditions = [...conditions];
      const matchedRows = await db
        .select()
        .from(product)
        .where(
          and(
            sql`${product.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
            ...visibleConditions
          )
        );
      const byId = new Map(matchedRows.map((row) => [row.id, row]));
      const rows = ids
        .map((id) => byId.get(id))
        .filter((row): row is (typeof matchedRows)[number] => row !== undefined);
      const relations = await loadProductRelations(
        db,
        storeId,
        rows,
        pricingContext
      );

      return {
        products: rows.map((row) => toProductDTO(row, relations)),
        count: localizedTotal,
      };
    }
  }

  if (match) {
    // Base searches (admin, no locale, localized fallback) read v2 base
    // documents. A correlated subquery keeps all matches visible to
    // count/pagination and binds only the match expression and store id, well
    // below D1's bound-parameter ceiling.
    conditions.push(sql`${product.id} IN (
      SELECT d.product_id
      FROM product_search_localized
      JOIN product_search_doc d ON d.id = product_search_localized.rowid
      JOIN product p ON p.id = d.product_id
      WHERE product_search_localized MATCH ${match}
        AND d.locale = ''
        AND d.store_id = ${storeId}
        AND p.store_id = ${storeId}
        AND p.deleted_at IS NULL
    )`);
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(product)
    .where(where);

  const rows = await db
    .select()
    .from(product)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const relations = await loadProductRelations(
    db,
    storeId,
    rows,
    pricingContext
  );

  return {
    products: rows.map((row) => toProductDTO(row, relations)),
    count: Number(value),
  };
}

export interface ProductSearchOptions {
  locale?: string;
}

/**
 * Search products for a storefront locale, falling back to base documents
 * when the localized index has no matching visible products.
 */
export async function searchProductsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  options: ProductSearchOptions = {}
): Promise<ProductListResult> {
  return await listProductsForStore(
    db,
    storeId,
    params,
    { locale: options.locale },
    undefined,
    options.locale
  );
}

export async function getProductById(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  pricingContext?: ProductPricingContext
): Promise<ProductDTO> {
  const [row] = await db
    .select()
    .from(product)
    .where(
      and(
        eq(product.id, productId),
        eq(product.storeId, storeId),
        isNull(product.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Product not found");
  }

  const relations = await loadProductRelations(
    db,
    storeId,
    [row],
    pricingContext
  );
  return toProductDTO(row, relations);
}

/**
 * Builds the `product_sales_channel.salesChannelId in (...)` predicate used
 * by storefront scoping. The list is bound as one JSON parameter expanded
 * with json_each, so even a large channel scope stays under D1's
 * bound-parameter limit; an empty list matches nothing.
 */
export function productSalesChannelCondition(
  salesChannelIds: readonly string[]
): SQL {
  if (salesChannelIds.length === 0) {
    // Fail closed: a key without active channels sees no products.
    return sql`0 = 1`;
  }

  return sql`${productSalesChannel.salesChannelId} IN (SELECT value FROM json_each(${JSON.stringify(salesChannelIds)}))`;
}

/**
 * True when the product is linked to at least one of `salesChannelIds`.
 * Queries stop at the first matching chunk, so a product visible through the
 * first channels avoids the remaining round trips.
 */
export async function isProductVisibleInSalesChannels(
  db: CommerceDatabase,
  productId: string,
  salesChannelIds: readonly string[]
): Promise<boolean> {
  if (salesChannelIds.length === 0) {
    return false;
  }

  for (const part of chunk(salesChannelIds)) {
    const [row] = await db
      .select({ productId: productSalesChannel.productId })
      .from(productSalesChannel)
      .where(
        and(
          eq(productSalesChannel.productId, productId),
          inArray(productSalesChannel.salesChannelId, part)
        )
      )
      .limit(1);

    if (row) {
      return true;
    }
  }

  return false;
}

export async function createProductForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreateProductInput
): Promise<ProductDTO> {
  const handle = await resolveProductHandle(
    db,
    storeId,
    input.title,
    input.handle
  );

  await assertTypeAndCollection(
    db,
    storeId,
    input.typeId,
    input.collectionId
  );
  await assertCategories(db, storeId, input.categoryIds);
  await assertSalesChannels(db, storeId, input.salesChannelIds);

  const productId = newId(ID_PREFIX.product);

  const optionRecords = input.options.map((option, index) => ({
    id: newId(ID_PREFIX.productOption),
    title: option.title,
    isExclusive: option.isExclusive,
    values: option.values.map((value, valueIndex) => ({
      id: newId(ID_PREFIX.productOptionValue),
      value,
      rank: valueIndex,
    })),
    sort: index,
  }));

  const variantRecords = input.variants.map((variant, index) => {
    const links: string[] = [];

    for (const [optionTitle, value] of Object.entries(variant.options)) {
      const option = optionRecords.find(
        (candidate) =>
          candidate.title.toLowerCase() === optionTitle.trim().toLowerCase()
      );
      if (!option) {
        throw new CommerceError(
          "invalid_data",
          `Unknown product option "${optionTitle}"`
        );
      }

      let optionValue = option.values.find(
        (candidate) => candidate.value === value
      );
      if (!optionValue) {
        optionValue = {
          id: newId(ID_PREFIX.productOptionValue),
          value,
          rank: option.values.length,
        };
        option.values.push(optionValue);
      }
      links.push(optionValue.id);
    }

    return {
      id: newId(ID_PREFIX.productVariant),
      ...variant,
      sort: variant.variantRank || index,
      links,
    };
  });

  const tagRecords = await resolveTagRecords(db, storeId, input.tags);

  try {
    const statements: BatchItem<"sqlite">[] = [
      db.insert(product).values({
        id: productId,
        storeId,
        title: input.title,
        handle,
        subtitle: input.subtitle ?? null,
        description: input.description ?? null,
        isGiftcard: input.isGiftcard,
        status: input.status,
        thumbnail: input.thumbnail ?? null,
        weight: input.weight ?? null,
        length: input.length ?? null,
        height: input.height ?? null,
        width: input.width ?? null,
        originCountry: input.originCountry ?? null,
        hsCode: input.hsCode ?? null,
        midCode: input.midCode ?? null,
        material: input.material ?? null,
        discountable: input.discountable,
        externalId: input.externalId ?? null,
        typeId: input.typeId ?? null,
        collectionId: input.collectionId ?? null,
        metadata: input.metadata ?? null,
      }),
    ];

    for (const option of optionRecords) {
      statements.push(
        db.insert(productOption).values({
          id: option.id,
          storeId,
          productId,
          title: option.title,
          isExclusive: option.isExclusive,
        })
      );
      for (const value of option.values) {
        statements.push(
          db.insert(productOptionValue).values({
            id: value.id,
            storeId,
            optionId: option.id,
            value: value.value,
            rank: value.rank,
          })
        );
      }
    }

    for (const variant of variantRecords) {
      statements.push(
        db.insert(productVariant).values({
          id: variant.id,
          storeId,
          productId,
          title: variant.title,
          sku: variant.sku ?? null,
          barcode: variant.barcode ?? null,
          ean: variant.ean ?? null,
          upc: variant.upc ?? null,
          allowBackorder: variant.allowBackorder,
          manageInventory: variant.manageInventory,
          hsCode: variant.hsCode ?? null,
          originCountry: variant.originCountry ?? null,
          midCode: variant.midCode ?? null,
          material: variant.material ?? null,
          weight: variant.weight ?? null,
          length: variant.length ?? null,
          height: variant.height ?? null,
          width: variant.width ?? null,
          variantRank: variant.sort,
          thumbnail: variant.thumbnail ?? null,
          metadata: variant.metadata ?? null,
        })
      );

      for (const optionValueId of variant.links) {
        statements.push(
          db.insert(productVariantOption).values({
            variantId: variant.id,
            optionValueId,
          })
        );
      }
    }

    for (const image of input.images) {
      statements.push(
        db.insert(productImage).values({
          id: newId(ID_PREFIX.productImage),
          storeId,
          productId,
          url: image.url,
          rank: image.rank,
        })
      );
    }

    for (const tag of tagRecords) {
      if (tag.created) {
        statements.push(
          db.insert(productTag).values({
            id: tag.id,
            storeId,
            value: tag.value,
          })
        );
      }
      statements.push(
        db.insert(productTags).values({ productId, tagId: tag.id })
      );
    }

    for (const categoryId of input.categoryIds) {
      statements.push(
        db.insert(productCategoryProduct).values({ productId, categoryId })
      );
    }

    for (const salesChannelId of input.salesChannelIds) {
      statements.push(
        db.insert(productSalesChannel).values({ productId, salesChannelId })
      );
    }

    // D1 does not support interactive transactions. batch() is atomic.
    const [firstStatement, ...restStatements] = statements;
    await db.batch([firstStatement, ...restStatements]);

    return await getProductById(db, storeId, productId);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A product or variant with the same handle, SKU, barcode, EAN or UPC already exists"
      );
    }
    throw error;
  }
}

export async function updateProductForStore(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  input: UpdateProductInput
): Promise<ProductDTO> {
  const current = await getProductById(db, storeId, productId);

  if (input.handle && input.handle !== current.handle) {
    const [existing] = await db
      .select({ id: product.id })
      .from(product)
      .where(
        and(
          eq(product.storeId, storeId),
          eq(product.handle, input.handle),
          ne(product.id, productId),
          isNull(product.deletedAt)
        )
      )
      .limit(1);

    if (existing) {
      throw new CommerceError(
        "duplicate_error",
        `Product handle "${input.handle}" already exists`
      );
    }
  }

  await assertTypeAndCollection(
    db,
    storeId,
    input.typeId ?? undefined,
    input.collectionId ?? undefined
  );
  if (input.categoryIds !== undefined) {
    await assertCategories(db, storeId, input.categoryIds);
  }
  if (input.salesChannelIds !== undefined) {
    await assertSalesChannels(db, storeId, input.salesChannelIds);
  }

  const set: Partial<typeof product.$inferInsert> = {};

  if (input.title !== undefined) set.title = input.title;
  if (input.handle !== undefined) set.handle = input.handle;
  if (input.subtitle !== undefined) set.subtitle = input.subtitle;
  if (input.description !== undefined) set.description = input.description;
  if (input.isGiftcard !== undefined) set.isGiftcard = input.isGiftcard;
  if (input.status !== undefined) set.status = input.status;
  if (input.thumbnail !== undefined) set.thumbnail = input.thumbnail;
  if (input.weight !== undefined) set.weight = input.weight;
  if (input.length !== undefined) set.length = input.length;
  if (input.height !== undefined) set.height = input.height;
  if (input.width !== undefined) set.width = input.width;
  if (input.originCountry !== undefined)
    set.originCountry = input.originCountry;
  if (input.hsCode !== undefined) set.hsCode = input.hsCode;
  if (input.midCode !== undefined) set.midCode = input.midCode;
  if (input.material !== undefined) set.material = input.material;
  if (input.discountable !== undefined) set.discountable = input.discountable;
  if (input.externalId !== undefined) set.externalId = input.externalId;
  if (input.typeId !== undefined) set.typeId = input.typeId;
  if (input.collectionId !== undefined) set.collectionId = input.collectionId;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  const statements: BatchItem<"sqlite">[] = [];

  if (Object.keys(set).length > 0) {
    statements.push(
      db
        .update(product)
        .set(set)
        .where(and(eq(product.id, productId), eq(product.storeId, storeId)))
    );
  }

  if (input.images !== undefined) {
    statements.push(
      db
        .update(productImage)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(productImage.productId, productId),
            isNull(productImage.deletedAt)
          )
        )
    );

    for (const image of input.images) {
      statements.push(
        db.insert(productImage).values({
          id: newId(ID_PREFIX.productImage),
          storeId,
          productId,
          url: image.url,
          rank: image.rank,
        })
      );
    }
  }

  if (input.tags !== undefined) {
    statements.push(
      db.delete(productTags).where(eq(productTags.productId, productId))
    );

    const tagRecords = await resolveTagRecords(db, storeId, input.tags);
    for (const tag of tagRecords) {
      if (tag.created) {
        statements.push(
          db.insert(productTag).values({
            id: tag.id,
            storeId,
            value: tag.value,
          })
        );
      }
      statements.push(
        db.insert(productTags).values({ productId, tagId: tag.id })
      );
    }
  }

  if (input.categoryIds !== undefined) {
    statements.push(
      db
        .delete(productCategoryProduct)
        .where(eq(productCategoryProduct.productId, productId))
    );

    for (const categoryId of input.categoryIds) {
      statements.push(
        db.insert(productCategoryProduct).values({ productId, categoryId })
      );
    }
  }

  if (input.salesChannelIds !== undefined) {
    statements.push(
      db
        .delete(productSalesChannel)
        .where(eq(productSalesChannel.productId, productId))
    );

    for (const salesChannelId of input.salesChannelIds) {
      statements.push(
        db.insert(productSalesChannel).values({ productId, salesChannelId })
      );
    }
  }

  // The product UPDATE trigger clears localized documents to avoid stale
  // translations; rebuild them from live translation/base rows in the same
  // D1 batch so product and search state commit or roll back together.
  const batchStatements: D1PreparedStatement[] = [
    ...statements.map((statement) => toD1PreparedStatement(db, statement)),
    ...buildProductLocaleSearchDocStatements(db, storeId, productId),
  ];

  try {
    await db.$client.batch(batchStatements);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A product with this handle already exists"
      );
    }
    throw error;
  }

  return await getProductById(db, storeId, productId);
}

export async function deleteProductForStore(
  db: CommerceDatabase,
  storeId: string,
  productId: string
): Promise<string> {
  await getProductById(db, storeId, productId);

  const now = new Date();

  await db.batch([
    db
      .update(productVariant)
      .set({ deletedAt: now })
      .where(
        and(
          eq(productVariant.productId, productId),
          isNull(productVariant.deletedAt)
        )
      ),
    db
      .update(productOption)
      .set({ deletedAt: now })
      .where(
        and(
          eq(productOption.productId, productId),
          isNull(productOption.deletedAt)
        )
      ),
    db
      .update(productImage)
      .set({ deletedAt: now })
      .where(
        and(
          eq(productImage.productId, productId),
          isNull(productImage.deletedAt)
        )
      ),
    db
      .update(product)
      .set({ deletedAt: now })
      .where(and(eq(product.id, productId), eq(product.storeId, storeId))),
  ]);

  return productId;
}

/**
 * Restores a soft-deleted product. Clearing `deleted_at` fires the product
 * UPDATE trigger which refreshes the base search document, then localized
 * documents are rebuilt from the existing translation rows.
 */
export async function restoreProductForStore(
  db: CommerceDatabase,
  storeId: string,
  productId: string
): Promise<ProductDTO> {
  const [existing] = await db
    .select({ id: product.id, deletedAt: product.deletedAt })
    .from(product)
    .where(and(eq(product.id, productId), eq(product.storeId, storeId)))
    .limit(1);

  if (!existing) {
    throw new CommerceError("not_found", "Product not found");
  }

  const statements: BatchItem<"sqlite">[] = [];

  if (existing.deletedAt !== null) {
    const deletedAt = existing.deletedAt;
    // deleteProductForStore stamps the product and its active children with
    // the same timestamp. Restore only the children deleted by that cascade;
    // children individually deleted earlier keep their `deleted_at`.
    statements.push(
      db
        .update(productVariant)
        .set({ deletedAt: null })
        .where(
          and(
            eq(productVariant.productId, productId),
            eq(productVariant.storeId, storeId),
            eq(productVariant.deletedAt, deletedAt)
          )
        ),
      db
        .update(productOption)
        .set({ deletedAt: null })
        .where(
          and(
            eq(productOption.productId, productId),
            eq(productOption.storeId, storeId),
            eq(productOption.deletedAt, deletedAt)
          )
        ),
      db
        .update(productImage)
        .set({ deletedAt: null })
        .where(
          and(
            eq(productImage.productId, productId),
            eq(productImage.storeId, storeId),
            eq(productImage.deletedAt, deletedAt)
          )
        ),
      db
        .update(product)
        .set({ deletedAt: null })
        .where(and(eq(product.id, productId), eq(product.storeId, storeId)))
    );
  }

  // Rebuild locale docs from the restored/active product and existing
  // translation rows in the same atomic batch as the product restore.
  await db.$client.batch([
    ...statements.map((statement) => toD1PreparedStatement(db, statement)),
    ...buildProductLocaleSearchDocStatements(db, storeId, productId),
  ]);

  return await getProductById(db, storeId, productId);
}
