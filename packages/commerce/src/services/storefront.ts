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
import { CommerceError } from "../common/errors";
import type { ListParams } from "../common/pagination";
import type { CommerceDatabase } from "../db";
import {
  toProductCategoryDTO,
  toProductCollectionDTO,
  type ProductCategoryDTO,
  type ProductCollectionDTO,
  type ProductDTO,
} from "../dto/product";
import type { RegionDTO } from "../dto/region";
import {
  product,
  productCategory,
  productCategoryProduct,
  productCollection,
  productSalesChannel,
} from "../schema/catalog";
import { storeCurrency } from "../schema/store";
import {
  getProductById,
  isProductVisibleInSalesChannels,
  listProductsForStore,
  productSalesChannelCondition,
  type ProductListFilters,
  type ProductPricingContext,
} from "./catalog";
import { assertCurrencyExists } from "./currency";
import { getRegionById, listRegionsForStore } from "./region";
import {
  applyCategoryTranslationsForStore,
  applyCollectionTranslationsForStore,
  applyProductTranslationsForStore,
} from "./translation";

/**
 * Storefront reads run on publishable keys only; no buyer identity is
 * available without auth middleware. `customer.id` and `customer.groups.id`
 * price rules and customer-scoped price lists therefore fail closed here.
 * Cart pricing supplies the customer from the cart row instead.
 */
export interface StorefrontContext {
  regionId: string | null;
  currencyCode: string;
  quantity: number;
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

  if (input.regionId) {
    const region = await getRegionById(db, storeId, input.regionId);
    return {
      regionId: region.id,
      currencyCode: region.currency_code,
      quantity,
      salesChannelIds,
    };
  }

  if (input.currencyCode) {
    return {
      regionId: null,
      currencyCode: await assertCurrencyExists(db, input.currencyCode),
      quantity,
      salesChannelIds,
    };
  }

  return {
    regionId: null,
    currencyCode: await resolveDefaultStoreCurrency(db, storeId),
    quantity,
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
  };

  const result = await listProductsForStore(
    db,
    storeId,
    params,
    {
      ...filters,
      status: "published",
      salesChannelIds: context.salesChannelIds,
    },
    pricingContext
  );

  return {
    products: await applyProductTranslationsForStore(
      db,
      storeId,
      locale,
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

  return {
    categories: await applyCategoryTranslationsForStore(
      db,
      storeId,
      locale,
      rows.map(toProductCategoryDTO)
    ),
    count: Number(value),
  };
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

  return {
    collections: await applyCollectionTranslationsForStore(
      db,
      storeId,
      locale,
      rows.map(toProductCollectionDTO)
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
