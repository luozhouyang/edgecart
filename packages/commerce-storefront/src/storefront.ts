import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  isNull,
  like,
  or,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  CommerceError,
  toProductCategoryDTO,
  toProductCollectionDTO,
  product,
  productCategory,
  productCategoryProduct,
  productCollection,
  productSalesChannel,
  storeCurrency,
  assertCurrencyExists,
} from "@edgecart/commerce-core";
import type { ListParams, CommerceDatabase } from "@edgecart/commerce-core";
import type { ProductCategoryDTO, ProductCollectionDTO, ProductDTO, RegionDTO } from "@edgecart/contract";

import {
  getProductById,
  isProductVisibleInSalesChannels,
  listProductsForStore,
  productSalesChannelCondition,
  applyCategoryTranslationsForStore,
  applyCollectionTranslationsForStore,
  applyProductTranslationsForStore,
} from "@edgecart/commerce-catalog";
import type {
  ProductListFilters,
  ProductPricingContext,
} from "@edgecart/commerce-catalog";

import {
  getCustomerGroupIdsForCustomer,
  getRegionById,
  listRegionsForStore,
  loadPublicMetafields,
} from "@edgecart/commerce-sales";

/**
 * Storefront reads are public on a publishable key, but routes may resolve an
 * optional buyer from a Better Auth session. When present, customer and
 * customer-group price rules and price lists participate in pricing; guests
 * simply get an empty customer context (fail closed for buyer-scoped rules).
 */
export interface StorefrontContext {
  regionId: string | null;
  currencyCode: string;
  quantity: number;
  customerId: string | null;
  customerGroupIds: string[];
  /**
   * Sales channels bound to the publishable API key. Storefront reads are
   * limited to products linked to at least one of these channels; an empty
   * list exposes nothing (fail closed).
   */
  salesChannelIds: string[];
}

export interface StorefrontContextInput {
  regionId?: string;
  currencyCode?: string;
  quantity?: number;
  customerId?: string;
  salesChannelIds?: string[];
}

export async function resolveStorefrontContext(
  db: CommerceDatabase,
  storeId: string,
  input: StorefrontContextInput = {}
): Promise<StorefrontContext> {
  const quantity =
    input.quantity === undefined
      ? 1
      : Math.max(1, Math.floor(input.quantity));
  const salesChannelIds = input.salesChannelIds ?? [];
  const customerId = input.customerId ?? null;
  const customerGroupIds = customerId
    ? await getCustomerGroupIdsForCustomer(db, storeId, customerId)
    : [];

  if (input.regionId) {
    const region = await getRegionById(db, storeId, input.regionId);
    return {
      regionId: region.id,
      currencyCode: region.currencyCode,
      quantity,
      customerId,
      customerGroupIds,
      salesChannelIds,
    };
  }

  if (input.currencyCode) {
    return {
      regionId: null,
      currencyCode: await assertCurrencyExists(db, input.currencyCode),
      quantity,
      customerId,
      customerGroupIds,
      salesChannelIds,
    };
  }

  return {
    regionId: null,
    currencyCode: await resolveDefaultStoreCurrency(db, storeId),
    quantity,
    customerId,
    customerGroupIds,
    salesChannelIds,
  };
}

export interface StorefrontProductListResult {
  products: ProductDTO[];
  count: number;
}

export async function listStorefrontProducts(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: Omit<ProductListFilters, "status">,
  context: StorefrontContext,
  locale?: string
): Promise<StorefrontProductListResult> {
  const pricingContext: ProductPricingContext = {
    currencyCode: context.currencyCode,
    quantity: context.quantity,
    regionId: context.regionId,
    customerId: context.customerId,
    customerGroupIds: context.customerGroupIds,
  };

  // Normalize the locale once so direct library callers get the same trimmed
  // locale for localized search and display translation lookups as the HTTP
  // routes do. The explicit argument wins; otherwise honor filters.locale,
  // matching listProductsForStore.
  const activeLocale =
    (locale === undefined ? filters.locale : locale)?.trim() || undefined;

  const result = await listProductsForStore(
    db,
    storeId,
    params,
    {
      ...filters,
      locale: activeLocale,
      status: "published",
      salesChannelIds: context.salesChannelIds,
    },
    pricingContext,
    activeLocale
  );

  return {
    products: await applyProductTranslationsForStore(
      db,
      storeId,
      activeLocale,
      result.products
    ),
    count: result.count,
  };
}

export async function getStorefrontProduct(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  context: StorefrontContext,
  locale?: string
): Promise<ProductDTO> {
  const product = await getProductById(db, storeId, productId, {
    currencyCode: context.currencyCode,
    quantity: context.quantity,
    regionId: context.regionId,
    customerId: context.customerId,
    customerGroupIds: context.customerGroupIds,
  });

  if (
    product.status !== "published" ||
    !(await isProductVisibleInSalesChannels(
      db,
      productId,
      context.salesChannelIds
    ))
  ) {
    throw new CommerceError("not_found", "Product not found");
  }

  const [translated] = await applyProductTranslationsForStore(
    db,
    storeId,
    locale,
    [product]
  );
  return translated;
}

/**
 * Lists active, non-internal categories that contain at least one published
 * product in one of the caller's sales channels, mirroring Medusa's store
 * category scoping. Categories without a channel-visible product are hidden.
 */
export async function listStorefrontCategories(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  salesChannelIds: readonly string[],
  locale?: string
): Promise<{ categories: ProductCategoryDTO[]; count: number }> {
  if (salesChannelIds.length === 0) {
    return { categories: [], count: 0 };
  }

  const conditions: SQL[] = [
    eq(productCategory.storeId, storeId),
    isNull(productCategory.deletedAt),
    eq(productCategory.isActive, true),
    eq(productCategory.isInternal, false),
    exists(
      db
        .select({ productId: productCategoryProduct.productId })
        .from(productCategoryProduct)
        .innerJoin(
          product,
          eq(product.id, productCategoryProduct.productId)
        )
        .innerJoin(
          productSalesChannel,
          eq(productSalesChannel.productId, product.id)
        )
        .where(
          and(
            eq(productCategoryProduct.categoryId, productCategory.id),
            eq(product.storeId, storeId),
            eq(product.status, "published"),
            isNull(product.deletedAt),
            productSalesChannelCondition(salesChannelIds)
          )
        )
    ),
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
    categories: await applyCategoryTranslationsForStore(
      db,
      storeId,
      locale,
      rows.map((row) =>
        toProductCategoryDTO(row, metafields.get(row.id) ?? {})
      )
    ),
    count: Number(value),
  };
}

/**
 * Resolves a category by its exact handle without requiring a visible product.
 * Product visibility is applied when its products are listed, so an existing
 * but empty category can render its empty state instead of a 404.
 */
export async function getStorefrontCategoryByHandle(
  db: CommerceDatabase,
  storeId: string,
  handle: string,
  locale?: string
): Promise<ProductCategoryDTO | null> {
  const [row] = await db
    .select()
    .from(productCategory)
    .where(
      and(
        eq(productCategory.storeId, storeId),
        eq(productCategory.handle, handle),
        isNull(productCategory.deletedAt),
        eq(productCategory.isActive, true),
        eq(productCategory.isInternal, false)
      )
    )
    .limit(1);
  if (!row) return null;
  const metafields = await loadPublicMetafields(db, storeId, "category", [
    row.id,
  ]);
  const [translated] = await applyCategoryTranslationsForStore(
    db,
    storeId,
    locale,
    [toProductCategoryDTO(row, metafields.get(row.id) ?? {})]
  );
  return translated ?? null;
}

/**
 * Resolves a collection by its exact handle without requiring a visible
 * product, so an existing but empty collection can render its empty state.
 */
export async function getStorefrontCollectionByHandle(
  db: CommerceDatabase,
  storeId: string,
  handle: string,
  locale?: string
): Promise<ProductCollectionDTO | null> {
  const [row] = await db
    .select()
    .from(productCollection)
    .where(
      and(
        eq(productCollection.storeId, storeId),
        eq(productCollection.handle, handle),
        isNull(productCollection.deletedAt)
      )
    )
    .limit(1);
  if (!row) return null;
  const metafields = await loadPublicMetafields(db, storeId, "collection", [
    row.id,
  ]);
  const [translated] = await applyCollectionTranslationsForStore(
    db,
    storeId,
    locale,
    [toProductCollectionDTO(row, metafields.get(row.id) ?? {})]
  );
  return translated ?? null;
}

/**
 * Lists collections that contain at least one published product in one of the
 * caller's sales channels.
 */
export async function listStorefrontCollections(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  salesChannelIds: readonly string[],
  locale?: string
): Promise<{ collections: ProductCollectionDTO[]; count: number }> {
  if (salesChannelIds.length === 0) {
    return { collections: [], count: 0 };
  }

  const conditions: SQL[] = [
    eq(productCollection.storeId, storeId),
    isNull(productCollection.deletedAt),
    exists(
      db
        .select({ productId: product.id })
        .from(product)
        .innerJoin(
          productSalesChannel,
          eq(productSalesChannel.productId, product.id)
        )
        .where(
          and(
            eq(product.collectionId, productCollection.id),
            eq(product.storeId, storeId),
            eq(product.status, "published"),
            isNull(product.deletedAt),
            productSalesChannelCondition(salesChannelIds)
          )
        )
    ),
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
    collections: await applyCollectionTranslationsForStore(
      db,
      storeId,
      locale,
      rows.map((row) =>
        toProductCollectionDTO(row, metafields.get(row.id) ?? {})
      )
    ),
    count: Number(value),
  };
}

export async function listStorefrontRegions(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams
): Promise<{ regions: RegionDTO[]; count: number }> {
  return await listRegionsForStore(db, storeId, {
    ...params,
    limit: Math.min(params.limit, 100),
  });
}

async function resolveDefaultStoreCurrency(
  db: CommerceDatabase,
  storeId: string
): Promise<string> {
  const [defaultCurrency] = await db
    .select({ code: storeCurrency.currencyCode })
    .from(storeCurrency)
    .where(
      and(
        eq(storeCurrency.storeId, storeId),
        eq(storeCurrency.isDefault, true)
      )
    )
    .limit(1);

  if (defaultCurrency) {
    return defaultCurrency.code;
  }

  const [anyCurrency] = await db
    .select({ code: storeCurrency.currencyCode })
    .from(storeCurrency)
    .where(eq(storeCurrency.storeId, storeId))
    .limit(1);

  if (!anyCurrency) {
    throw new CommerceError("invalid_data", "Store has no currency configured");
  }

  return anyCurrency.code;
}
