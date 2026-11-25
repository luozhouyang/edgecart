import { and, eq } from "drizzle-orm";
import { CommerceError } from "../common/errors";
import type { ListParams } from "../common/pagination";
import type { CommerceDatabase } from "../db";
import type {
  ProductCategoryDTO,
  ProductCollectionDTO,
  ProductDTO,
} from "../dto/product";
import type { RegionDTO } from "../dto/region";
import { storeCurrency } from "../schema/store";
import {
  getProductById,
  listProductsForStore,
  type ProductListFilters,
  type ProductPricingContext,
} from "./catalog";
import { listCategoriesForStore } from "./categories";
import { listCollectionsForStore } from "./collections";
import { assertCurrencyExists } from "./currency";
import { getRegionById, listRegionsForStore } from "./region";
import { applyProductTranslationsForStore } from "./translation";

export interface StorefrontContext {
  regionId: string | null;
  currencyCode: string;
  quantity: number;
}

export interface StorefrontContextInput {
  regionId?: string;
  currencyCode?: string;
  quantity?: number;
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

  if (input.regionId) {
    const region = await getRegionById(db, storeId, input.regionId);
    return {
      regionId: region.id,
      currencyCode: region.currency_code,
      quantity,
    };
  }

  if (input.currencyCode) {
    return {
      regionId: null,
      currencyCode: await assertCurrencyExists(db, input.currencyCode),
      quantity,
    };
  }

  return {
    regionId: null,
    currencyCode: await resolveDefaultStoreCurrency(db, storeId),
    quantity,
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
  };

  const result = await listProductsForStore(
    db,
    storeId,
    params,
    { ...filters, status: "published" },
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
  });

  if (product.status !== "published") {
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

export async function listStorefrontCategories(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams
): Promise<{ categories: ProductCategoryDTO[]; count: number }> {
  return await listCategoriesForStore(db, storeId, params, {
    isActive: true,
    isInternal: false,
  });
}

export async function listStorefrontCollections(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams
): Promise<{ collections: ProductCollectionDTO[]; count: number }> {
  return await listCollectionsForStore(db, storeId, params);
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
