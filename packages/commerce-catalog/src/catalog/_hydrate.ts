import { loadPublicMetafields } from "@edgecart/commerce-sales";
import { loadVariantInventoryItems } from "../inventory";
import { loadPricesForVariantIds, resolvePricesForVariantIds } from "../pricing";
import type { ResolvedVariantPrice } from "../pricing";
import {
  inChunks,
  productVariant,
  productOption,
  productImage,
  productTags,
  productTag,
  productCategoryProduct,
  productCategory,
  productOptionValue,
  productVariantOption,
  productType,
  productCollection,
  chunk,
  toProductVariantDTO,
  toProductOptionValueDTO,
  CommerceError,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, ProductRow, ProductRelations, ProductVariantRow } from "@edgecart/commerce-core";
import type { CalculatedPriceDTO, PriceDTO, ProductVariantInventoryItemDTO, ProductVariantDTO } from "@edgecart/contract";
import { and, eq, inArray, isNull, asc } from "drizzle-orm";
import { unique } from "./_shared";

export interface ProductPricingContext {
  currencyCode: string;
  quantity: number;
  /** Region used to evaluate `region.id` price rules. */
  regionId?: string | null;
  /** Buyer used to evaluate `customer.id` price rules. */
  customerId?: string | null;
  /**
   * Customer groups used to evaluate `customer.groups.id` price rules.
   * Cart and storefront flows resolve these from `customer_group_customer`
   * via `getCustomerGroupIdsForCustomer`; callers without a buyer context
   * leave this empty.
   */
  customerGroupIds?: string[];
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

export async function loadProductRelations(
  db: CommerceDatabase,
  storeId: string,
  rows: ProductRow[],
  pricingContext?: ProductPricingContext
): Promise<ProductRelations> {
  const productIds = rows.map((row) => row.id);

  if (productIds.length === 0) {
    return {
      variants: [],
      options: [],
      optionValues: [],
      variantOptions: [],
      variantPrices: new Map(),
      variantCalculatedPrices: new Map(),
      variantInventoryItems: new Map(),
      images: [],
      tags: [],
      categories: [],
      types: new Map(),
      collections: new Map(),
      metafields: new Map(),
      variantMetafields: new Map(),
      collectionMetafields: new Map(),
      categoryMetafields: new Map(),
    };
  }

  const [
    variants,
    options,
    images,
    tagRows,
    categoryRows,
    metafields,
  ] = await Promise.all([
    inChunks(productIds, (part) =>
      db
        .select()
        .from(productVariant)
        .where(
          and(
            eq(productVariant.storeId, storeId),
            inArray(productVariant.productId, part),
            isNull(productVariant.deletedAt)
          )
        )
        .orderBy(asc(productVariant.variantRank), asc(productVariant.createdAt))
    ),
    inChunks(productIds, (part) =>
      db
        .select()
        .from(productOption)
        .where(
          and(
            eq(productOption.storeId, storeId),
            inArray(productOption.productId, part),
            isNull(productOption.deletedAt)
          )
        )
        .orderBy(asc(productOption.createdAt))
    ),
    inChunks(productIds, (part) =>
      db
        .select()
        .from(productImage)
        .where(
          and(
            eq(productImage.storeId, storeId),
            inArray(productImage.productId, part),
            isNull(productImage.deletedAt)
          )
        )
        .orderBy(asc(productImage.rank), asc(productImage.createdAt))
    ),
    inChunks(productIds, (part) =>
      db
        .select({ productId: productTags.productId, tag: productTag })
        .from(productTags)
        .innerJoin(productTag, eq(productTag.id, productTags.tagId))
        .where(
          and(
            inArray(productTags.productId, part),
            isNull(productTag.deletedAt)
          )
        )
    ),
    inChunks(productIds, (part) =>
      db
        .select({
          productId: productCategoryProduct.productId,
          category: productCategory,
        })
        .from(productCategoryProduct)
        .innerJoin(
          productCategory,
          eq(productCategory.id, productCategoryProduct.categoryId)
        )
        .where(
          and(
            inArray(productCategoryProduct.productId, part),
            isNull(productCategory.deletedAt)
          )
        )
    ),
    loadPublicMetafields(db, storeId, "product", productIds),
  ]);

  const optionIds = options.map((option) => option.id);
  const variantIds = variants.map((variant) => variant.id);
  const collectionIds = unique(
    rows.map((row) => row.collectionId).filter(isString)
  );
  const categoryIds = unique(
    categoryRows.map((row) => row.category.id)
  );

  const [
    optionValues,
    variantOptions,
    variantPrices,
    variantInventoryItems,
    variantCalculatedPrices,
    variantMetafields,
    collectionMetafields,
    categoryMetafields,
  ] = await Promise.all([
    inChunks(optionIds, (part) =>
      db
        .select()
        .from(productOptionValue)
        .where(
          and(
            eq(productOptionValue.storeId, storeId),
            inArray(productOptionValue.optionId, part),
            isNull(productOptionValue.deletedAt)
          )
        )
        .orderBy(asc(productOptionValue.rank))
    ),
    inChunks(variantIds, (part) =>
      db
        .select({
          variantId: productVariantOption.variantId,
          optionValueId: productVariantOption.optionValueId,
        })
        .from(productVariantOption)
        .where(inArray(productVariantOption.variantId, part))
    ),
    loadPricesForVariantIdsInChunks(db, storeId, variantIds),
    loadVariantInventoryItemsInChunks(db, storeId, variantIds),
    pricingContext
      ? resolveCalculatedPricesInChunks(
          db,
          storeId,
          variantIds,
          pricingContext
        )
      : Promise.resolve(new Map<string, CalculatedPriceDTO>()),
    loadPublicMetafields(db, storeId, "product_variant", variantIds),
    loadPublicMetafields(db, storeId, "collection", collectionIds),
    loadPublicMetafields(db, storeId, "category", categoryIds),
  ]);

  const typeIds = unique(rows.map((row) => row.typeId).filter(isString));

  const [types, collections] = await Promise.all([
    inChunks(typeIds, (part) =>
      db
        .select()
        .from(productType)
        .where(
          and(
            eq(productType.storeId, storeId),
            inArray(productType.id, part),
            isNull(productType.deletedAt)
          )
        )
    ),
    inChunks(collectionIds, (part) =>
      db
        .select()
        .from(productCollection)
        .where(
          and(
            eq(productCollection.storeId, storeId),
            inArray(productCollection.id, part),
            isNull(productCollection.deletedAt)
          )
        )
    ),
  ]);

  return {
    variants,
    options,
    optionValues,
    variantOptions,
    variantPrices,
    variantCalculatedPrices,
    variantInventoryItems,
    images,
    tags: tagRows,
    categories: categoryRows,
    types: new Map(types.map((row) => [row.id, row])),
    collections: new Map(collections.map((row) => [row.id, row])),
    metafields,
    variantMetafields,
    collectionMetafields,
    categoryMetafields,
  };
}

function toCalculatedPriceDTO(
  price: ResolvedVariantPrice
): CalculatedPriceDTO {
  return {
    calculatedAmount: price.amount,
    originalAmount: price.originalAmount,
    currencyCode: price.currencyCode,
    priceListId: price.priceListId,
    priceListType: price.priceListType,
  };
}

async function loadPricesForVariantIdsInChunks(
  db: CommerceDatabase,
  storeId: string,
  variantIds: string[]
): Promise<Map<string, PriceDTO[]>> {
  const result = new Map<string, PriceDTO[]>();

  for (const part of chunk(variantIds)) {
    const prices = await loadPricesForVariantIds(db, storeId, part);
    for (const [variantId, rows] of prices) {
      result.set(variantId, rows);
    }
  }

  return result;
}

async function loadVariantInventoryItemsInChunks(
  db: CommerceDatabase,
  storeId: string,
  variantIds: string[]
): Promise<Map<string, ProductVariantInventoryItemDTO[]>> {
  const result = new Map<string, ProductVariantInventoryItemDTO[]>();

  for (const part of chunk(variantIds)) {
    const items = await loadVariantInventoryItems(db, storeId, part);
    for (const [variantId, rows] of items) {
      result.set(variantId, rows);
    }
  }

  return result;
}

async function resolveCalculatedPricesInChunks(
  db: CommerceDatabase,
  storeId: string,
  variantIds: string[],
  pricingContext: ProductPricingContext
): Promise<Map<string, CalculatedPriceDTO>> {
  const result = new Map<string, CalculatedPriceDTO>();

  for (const part of chunk(variantIds)) {
    const prices = await resolvePricesForVariantIds(
      db,
      storeId,
      part,
      pricingContext.currencyCode,
      pricingContext.quantity,
      {
        context: {
          regionId: pricingContext.regionId,
          customerId: pricingContext.customerId,
          customerGroupIds: pricingContext.customerGroupIds,
          quantity: pricingContext.quantity,
        },
      }
    );
    for (const [variantId, price] of prices) {
      result.set(variantId, toCalculatedPriceDTO(price));
    }
  }

  return result;
}

export async function loadProductOptionRecords(
  db: CommerceDatabase,
  storeId: string,
  productId: string
): Promise<
  {
    id: string;
    title: string;
    values: { id: string; value: string; rank: number }[];
  }[]
> {
  const options = await db
    .select()
    .from(productOption)
    .where(
      and(
        eq(productOption.storeId, storeId),
        eq(productOption.productId, productId),
        isNull(productOption.deletedAt)
      )
    );

  if (options.length === 0) {
    return [];
  }

  const values = await inChunks(
    options.map((option) => option.id),
    (part) =>
      db
        .select()
        .from(productOptionValue)
        .where(
          and(
            eq(productOptionValue.storeId, storeId),
            inArray(productOptionValue.optionId, part),
            isNull(productOptionValue.deletedAt)
          )
        )
  );

  return options.map((option) => ({
    id: option.id,
    title: option.title,
    values: values
      .filter((value) => value.optionId === option.id)
      .map((value) => ({
        id: value.id,
        value: value.value,
        rank: value.rank,
      })),
  }));
}

export async function loadVariantDTO(
  db: CommerceDatabase,
  row: ProductVariantRow
): Promise<ProductVariantDTO> {
  const [values, pricesByVariant, inventoryItemsByVariant, metafieldsByVariant] =
    await Promise.all([
      db
        .select({ value: productOptionValue })
        .from(productVariantOption)
        .innerJoin(
          productOptionValue,
          eq(productOptionValue.id, productVariantOption.optionValueId)
        )
        .where(
          and(
            eq(productVariantOption.variantId, row.id),
            isNull(productOptionValue.deletedAt)
          )
        ),
      loadPricesForVariantIds(db, row.storeId, [row.id]),
      loadVariantInventoryItems(db, row.storeId, [row.id]),
      loadPublicMetafields(db, row.storeId, "product_variant", [row.id]),
    ]);

  return toProductVariantDTO(
    row,
    values.map((item) => toProductOptionValueDTO(item.value)),
    pricesByVariant.get(row.id) ?? [],
    inventoryItemsByVariant.get(row.id) ?? [],
    null,
    metafieldsByVariant.get(row.id) ?? {}
  );
}

export async function getVariantRow(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  variantId: string
): Promise<ProductVariantRow> {
  const [row] = await db
    .select()
    .from(productVariant)
    .where(
      and(
        eq(productVariant.id, variantId),
        eq(productVariant.storeId, storeId),
        eq(productVariant.productId, productId),
        isNull(productVariant.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Variant not found");
  }

  return row;
}

function isString(value: string | null): value is string {
  return typeof value === "string";
}
