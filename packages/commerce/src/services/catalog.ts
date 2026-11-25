import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  like,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { chunk, inChunks } from "../common/chunks";
import { CommerceError, isUniqueViolation } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import { mergeMetadata, type Metadata } from "../common/metadata";
import type { ListParams } from "../common/pagination";
import { slugify } from "../common/slug";
import {
  expectObject,
  optionalBoolean,
  optionalEnum,
  optionalMetadata,
  optionalNumber,
  optionalString,
  requiredString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import type { ProductVariantInventoryItemDTO } from "../dto/inventory";
import type { PriceDTO } from "../dto/pricing";
import {
  toProductDTO,
  toProductOptionValueDTO,
  toProductVariantDTO,
  type CalculatedPriceDTO,
  type ProductDTO,
  type ProductRelations,
  type ProductRow,
  type ProductVariantDTO,
  type ProductVariantRow,
} from "../dto/product";
import {
  PRODUCT_STATUSES,
  product,
  productCategory,
  productCategoryProduct,
  productCollection,
  productImage,
  productOption,
  productOptionValue,
  productSalesChannel,
  productTag,
  productTags,
  productType,
  productVariant,
  productVariantOption,
  type ProductStatus,
} from "../schema/catalog";
import { salesChannel } from "../schema/sales-channel";
import { loadVariantInventoryItems } from "./inventory";
import {
  loadPricesForVariantIds,
  resolvePricesForVariantIds,
  type ResolvedVariantPrice,
} from "./pricing";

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
}

export interface ProductPricingContext {
  currencyCode: string;
  quantity: number;
  /** Region used to evaluate `region.id` price rules. */
  regionId?: string | null;
  /** Buyer used to evaluate `customer.id` price rules. */
  customerId?: string | null;
  /**
   * Customer groups used to evaluate `customer.groups.id` price rules.
   * No customer-group table exists yet, so current callers leave this empty.
   */
  customerGroupIds?: string[];
}

interface ParsedOption {
  title: string;
  isExclusive: boolean;
  values: string[];
}

interface ParsedVariant {
  title: string;
  sku?: string;
  barcode?: string;
  ean?: string;
  upc?: string;
  allowBackorder: boolean;
  manageInventory: boolean;
  hsCode?: string;
  originCountry?: string;
  midCode?: string;
  material?: string;
  weight?: number;
  length?: number;
  height?: number;
  width?: number;
  variantRank: number;
  thumbnail?: string;
  metadata?: Metadata;
  /** option title -> option value */
  options: Record<string, string>;
}

interface ParsedImage {
  url: string;
  rank: number;
}

interface CreateProductInput {
  title: string;
  handle?: string;
  subtitle?: string;
  description?: string;
  isGiftcard: boolean;
  status: ProductStatus;
  thumbnail?: string;
  weight?: number;
  length?: number;
  height?: number;
  width?: number;
  originCountry?: string;
  hsCode?: string;
  midCode?: string;
  material?: string;
  discountable: boolean;
  externalId?: string;
  typeId?: string;
  collectionId?: string;
  metadata?: Metadata;
  options: ParsedOption[];
  variants: ParsedVariant[];
  images: ParsedImage[];
  tags: string[];
  categoryIds: string[];
  salesChannelIds: string[];
}

interface UpdateProductInput {
  title?: string;
  handle?: string;
  subtitle?: string | null;
  description?: string | null;
  isGiftcard?: boolean;
  status?: ProductStatus;
  thumbnail?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  originCountry?: string | null;
  hsCode?: string | null;
  midCode?: string | null;
  material?: string | null;
  discountable?: boolean;
  externalId?: string | null;
  typeId?: string | null;
  collectionId?: string | null;
  metadata?: Metadata;
  images?: ParsedImage[];
  tags?: string[];
  categoryIds?: string[];
  salesChannelIds?: string[];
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

export async function listProductsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: ProductListFilters = {},
  pricingContext?: ProductPricingContext
): Promise<ProductListResult> {
  const conditions: SQL[] = [
    eq(product.storeId, storeId),
    isNull(product.deletedAt),
  ];

  if (params.q) {
    const pattern = `%${params.q}%`;
    const filter = or(
      like(product.title, pattern),
      like(product.handle, pattern),
      like(product.subtitle, pattern),
      like(product.externalId, pattern)
    );
    if (filter) {
      conditions.push(filter);
    }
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

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(product)
    .where(where);

  const orderColumn = productOrderColumn(params.order?.field);
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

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
 * Builds the `product_sales_channel.sales_channel_id in (...)` predicate used
 * by storefront scoping. IDs are chunked so each statement stays under D1's
 * bound-parameter limit; an empty list matches nothing.
 */
export function productSalesChannelCondition(
  salesChannelIds: readonly string[]
): SQL {
  if (salesChannelIds.length === 0) {
    // Fail closed: a key without active channels sees no products.
    return sql`0 = 1`;
  }

  const groups = chunk(salesChannelIds).map((ids) =>
    inArray(productSalesChannel.salesChannelId, ids)
  );
  const condition = or(...groups);
  return condition ?? sql`0 = 1`;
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
  body: unknown
): Promise<ProductDTO> {
  const input = parseCreateProductInput(body);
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
    const statements: unknown[] = [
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
    await db.batch(statements as never);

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
  body: unknown
): Promise<ProductDTO> {
  const current = await getProductById(db, storeId, productId);
  const input = parseUpdateProductInput(body);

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

  const set: Record<string, unknown> = {};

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

  const statements: unknown[] = [];

  if (Object.keys(set).length > 0) {
    statements.push(
      db
        .update(product)
        .set(set as never)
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

  if (statements.length > 0) {
    try {
      await db.batch(statements as never);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CommerceError(
          "duplicate_error",
          "A product with this handle already exists"
        );
      }
      throw error;
    }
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
  ] as never);

  return productId;
}

export async function createVariantForStore(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  body: unknown
): Promise<ProductVariantDTO> {
  const input = parseVariantInput(body, true);
  await getProductById(db, storeId, productId);

  const optionRecords = await loadProductOptionRecords(
    db,
    storeId,
    productId
  );

  const links: string[] = [];
  const extraValues: {
    id: string;
    optionId: string;
    value: string;
    rank: number;
  }[] = [];
  const variantOptions = input.options ?? {};

  for (const [optionTitle, value] of Object.entries(variantOptions)) {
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
      extraValues.push({
        id: optionValue.id,
        optionId: option.id,
        value,
        rank: optionValue.rank,
      });
    }
    links.push(optionValue.id);
  }

  const variantId = newId(ID_PREFIX.productVariant);

  try {
    const statements: unknown[] = [
      db.insert(productVariant).values({
        id: variantId,
        storeId,
        productId,
        title: input.title!,
        sku: input.sku ?? null,
        barcode: input.barcode ?? null,
        ean: input.ean ?? null,
        upc: input.upc ?? null,
        allowBackorder: input.allowBackorder ?? false,
        manageInventory: input.manageInventory ?? true,
        hsCode: input.hsCode ?? null,
        originCountry: input.originCountry ?? null,
        midCode: input.midCode ?? null,
        material: input.material ?? null,
        weight: input.weight ?? null,
        length: input.length ?? null,
        height: input.height ?? null,
        width: input.width ?? null,
        variantRank: input.variantRank ?? 0,
        thumbnail: input.thumbnail ?? null,
        metadata: input.metadata ?? null,
      }),
    ];

    for (const value of extraValues) {
      statements.push(
        db.insert(productOptionValue).values({
          id: value.id,
          storeId,
          optionId: value.optionId,
          value: value.value,
          rank: value.rank,
        })
      );
    }

    for (const optionValueId of links) {
      statements.push(
        db.insert(productVariantOption).values({
          variantId,
          optionValueId,
        })
      );
    }

    await db.batch(statements as never);

    const [row] = await db
      .select()
      .from(productVariant)
      .where(eq(productVariant.id, variantId))
      .limit(1);

    return await loadVariantDTO(db, row!);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A variant with the same SKU, barcode, EAN or UPC already exists"
      );
    }
    throw error;
  }
}

export async function updateVariantForStore(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  variantId: string,
  body: unknown
): Promise<ProductVariantDTO> {
  await getProductById(db, storeId, productId);
  const current = await getVariantRow(db, storeId, productId, variantId);
  const input = parseVariantInput(body, false);

  const set: Record<string, unknown> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.sku !== undefined) set.sku = input.sku;
  if (input.barcode !== undefined) set.barcode = input.barcode;
  if (input.ean !== undefined) set.ean = input.ean;
  if (input.upc !== undefined) set.upc = input.upc;
  if (input.allowBackorder !== undefined)
    set.allowBackorder = input.allowBackorder;
  if (input.manageInventory !== undefined)
    set.manageInventory = input.manageInventory;
  if (input.hsCode !== undefined) set.hsCode = input.hsCode;
  if (input.originCountry !== undefined)
    set.originCountry = input.originCountry;
  if (input.midCode !== undefined) set.midCode = input.midCode;
  if (input.material !== undefined) set.material = input.material;
  if (input.weight !== undefined) set.weight = input.weight;
  if (input.length !== undefined) set.length = input.length;
  if (input.height !== undefined) set.height = input.height;
  if (input.width !== undefined) set.width = input.width;
  if (input.variantRank !== undefined) set.variantRank = input.variantRank;
  if (input.thumbnail !== undefined) set.thumbnail = input.thumbnail;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  const statements: unknown[] = [];

  if (Object.keys(set).length > 0) {
    statements.push(
      db
        .update(productVariant)
        .set(set as never)
        .where(
          and(
            eq(productVariant.id, variantId),
            eq(productVariant.storeId, storeId)
          )
        )
    );
  }

  if (input.options !== undefined) {
    const variantOptions = input.options;

    statements.push(
      db
        .delete(productVariantOption)
        .where(eq(productVariantOption.variantId, variantId))
    );

    const optionRecords = await loadProductOptionRecords(
      db,
      storeId,
      productId
    );
    const extraValues: {
      id: string;
      optionId: string;
      value: string;
      rank: number;
    }[] = [];
    const links: string[] = [];

    for (const [optionTitle, value] of Object.entries(variantOptions)) {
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
        extraValues.push({
          id: optionValue.id,
          optionId: option.id,
          value,
          rank: optionValue.rank,
        });
      }
      links.push(optionValue.id);
    }

    for (const extra of extraValues) {
      statements.push(
        db.insert(productOptionValue).values({
          id: extra.id,
          storeId,
          optionId: extra.optionId,
          value: extra.value,
          rank: extra.rank,
        })
      );
    }

    for (const optionValueId of links) {
      statements.push(
        db.insert(productVariantOption).values({
          variantId,
          optionValueId,
        })
      );
    }
  }

  try {
    if (statements.length > 0) {
      await db.batch(statements as never);
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A variant with the same SKU, barcode, EAN or UPC already exists"
      );
    }
    throw error;
  }

  const [row] = await db
    .select()
    .from(productVariant)
    .where(eq(productVariant.id, variantId))
    .limit(1);

  return await loadVariantDTO(db, row!);
}

export async function deleteVariantForStore(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  variantId: string
): Promise<string> {
  await getVariantRow(db, storeId, productId, variantId);

  await db
    .update(productVariant)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(productVariant.id, variantId),
        eq(productVariant.storeId, storeId)
      )
    );

  return variantId;
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

async function loadProductRelations(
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
    };
  }

  const [variants, options, images, tagRows, categoryRows] = await Promise.all([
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
  ]);

  const optionIds = options.map((option) => option.id);
  const variantIds = variants.map((variant) => variant.id);

  const [
    optionValues,
    variantOptions,
    variantPrices,
    variantInventoryItems,
    variantCalculatedPrices,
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
  ]);

  const typeIds = unique(rows.map((row) => row.typeId).filter(isString));
  const collectionIds = unique(
    rows.map((row) => row.collectionId).filter(isString)
  );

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
  };
}

function toCalculatedPriceDTO(
  price: ResolvedVariantPrice
): CalculatedPriceDTO {
  return {
    calculated_amount: price.amount,
    original_amount: price.originalAmount,
    currency_code: price.currencyCode,
    price_list_id: price.priceListId,
    price_list_type: price.priceListType,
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

async function loadProductOptionRecords(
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

async function loadVariantDTO(
  db: CommerceDatabase,
  row: ProductVariantRow
): Promise<ProductVariantDTO> {
  const [values, pricesByVariant, inventoryItemsByVariant] = await Promise.all([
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
  ]);

  return toProductVariantDTO(
    row,
    values.map((item) => toProductOptionValueDTO(item.value)),
    pricesByVariant.get(row.id) ?? [],
    inventoryItemsByVariant.get(row.id) ?? []
  );
}

async function getVariantRow(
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

async function resolveProductHandle(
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

async function assertTypeAndCollection(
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

async function assertCategories(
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

async function assertSalesChannels(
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

async function resolveTagRecords(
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

function parseCreateProductInput(input: unknown): CreateProductInput {
  const body = expectObject(input);

  const title = requiredString(body, "title", { maxLength: 200 });
  const handle = normalizeHandle(optionalString(body, "handle", { maxLength: 80 }));
  const status = optionalEnum(body, "status", PRODUCT_STATUSES) ?? "draft";

  return {
    title,
    ...(handle !== undefined ? { handle } : {}),
    ...(optionalString(body, "subtitle", { maxLength: 200 }) !== undefined
      ? { subtitle: optionalString(body, "subtitle", { maxLength: 200 }) }
      : {}),
    ...(optionalString(body, "description") !== undefined
      ? { description: optionalString(body, "description") }
      : {}),
    isGiftcard: optionalBoolean(body, "is_giftcard") ?? false,
    status,
    ...(optionalString(body, "thumbnail", { maxLength: 500 }) !== undefined
      ? { thumbnail: optionalString(body, "thumbnail", { maxLength: 500 }) }
      : {}),
    ...(optionalNumber(body, "weight") !== undefined
      ? { weight: optionalNumber(body, "weight") }
      : {}),
    ...(optionalNumber(body, "length") !== undefined
      ? { length: optionalNumber(body, "length") }
      : {}),
    ...(optionalNumber(body, "height") !== undefined
      ? { height: optionalNumber(body, "height") }
      : {}),
    ...(optionalNumber(body, "width") !== undefined
      ? { width: optionalNumber(body, "width") }
      : {}),
    ...(optionalString(body, "origin_country", { maxLength: 2 }) !== undefined
      ? { originCountry: optionalString(body, "origin_country", { maxLength: 2 }) }
      : {}),
    ...(optionalString(body, "hs_code", { maxLength: 32 }) !== undefined
      ? { hsCode: optionalString(body, "hs_code", { maxLength: 32 }) }
      : {}),
    ...(optionalString(body, "mid_code", { maxLength: 32 }) !== undefined
      ? { midCode: optionalString(body, "mid_code", { maxLength: 32 }) }
      : {}),
    ...(optionalString(body, "material", { maxLength: 100 }) !== undefined
      ? { material: optionalString(body, "material", { maxLength: 100 }) }
      : {}),
    discountable: optionalBoolean(body, "discountable") ?? true,
    ...(optionalString(body, "external_id", { maxLength: 100 }) !== undefined
      ? { externalId: optionalString(body, "external_id", { maxLength: 100 }) }
      : {}),
    ...(optionalString(body, "type_id", { maxLength: 64 }) !== undefined
      ? { typeId: optionalString(body, "type_id", { maxLength: 64 }) }
      : {}),
    ...(optionalString(body, "collection_id", { maxLength: 64 }) !== undefined
      ? {
          collectionId: optionalString(body, "collection_id", { maxLength: 64 }),
        }
      : {}),
    ...(() => {
      const metadata = optionalMetadata(body);
      return metadata !== undefined ? { metadata } : {};
    })(),
    options: parseOptions(body.options),
    variants: parseVariants(body.variants),
    images: parseImages(body.images),
    tags: parseStringArray(body.tags, "tags"),
    categoryIds: parseStringArray(body.category_ids, "category_ids"),
    salesChannelIds: parseStringArray(
      body.sales_channel_ids,
      "sales_channel_ids"
    ),
  };
}

function parseUpdateProductInput(input: unknown): UpdateProductInput {
  const body = expectObject(input);

  const title = optionalString(body, "title", { maxLength: 200 });
  if (title !== undefined && title === "") {
    throw new CommerceError("invalid_data", "title must be a non-empty string");
  }

  const handle = normalizeHandle(
    optionalString(body, "handle", { maxLength: 80 })
  );

  const result: UpdateProductInput = {};

  if (title !== undefined) result.title = title;
  if (handle !== undefined) result.handle = handle;

  assignNullableString(result, "subtitle", body, "subtitle", 200);
  assignNullableString(result, "description", body, "description");
  assignNullableString(result, "thumbnail", body, "thumbnail", 500);
  assignNullableString(result, "originCountry", body, "origin_country", 2);
  assignNullableString(result, "hsCode", body, "hs_code", 32);
  assignNullableString(result, "midCode", body, "mid_code", 32);
  assignNullableString(result, "material", body, "material", 100);
  assignNullableString(result, "externalId", body, "external_id", 100);
  assignNullableString(result, "typeId", body, "type_id", 64);
  assignNullableString(result, "collectionId", body, "collection_id", 64);

  if (body.is_giftcard !== undefined)
    result.isGiftcard = optionalBoolean(body, "is_giftcard");
  if (body.discountable !== undefined)
    result.discountable = optionalBoolean(body, "discountable");

  const status = optionalEnum(body, "status", PRODUCT_STATUSES);
  if (status !== undefined) result.status = status;

  for (const [field, key] of [
    ["weight", "weight"],
    ["length", "length"],
    ["height", "height"],
    ["width", "width"],
  ] as const) {
    if (body[field] !== undefined) {
      const value = optionalNumber(body, field);
      result[key] = value === null ? null : value;
    }
  }

  if (body.metadata !== undefined) {
    const metadata = optionalMetadata(body);
    if (metadata !== undefined) result.metadata = metadata;
  }

  if (body.images !== undefined) result.images = parseImages(body.images);
  if (body.tags !== undefined)
    result.tags = parseStringArray(body.tags, "tags");
  if (body.category_ids !== undefined)
    result.categoryIds = parseStringArray(body.category_ids, "category_ids");
  if (body.sales_channel_ids !== undefined)
    result.salesChannelIds = parseStringArray(
      body.sales_channel_ids,
      "sales_channel_ids"
    );

  return result;
}

interface VariantInput {
  title?: string;
  sku?: string | null;
  barcode?: string | null;
  ean?: string | null;
  upc?: string | null;
  allowBackorder?: boolean;
  manageInventory?: boolean;
  hsCode?: string | null;
  originCountry?: string | null;
  midCode?: string | null;
  material?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  variantRank?: number;
  thumbnail?: string | null;
  metadata?: Metadata;
  options?: Record<string, string>;
}

function parseVariantInput(
  input: unknown,
  requireTitle: true
): VariantInput & { title: string };
function parseVariantInput(
  input: unknown,
  requireTitle: false
): VariantInput;
function parseVariantInput(
  input: unknown,
  requireTitle: boolean
): VariantInput {
  const body = expectObject(input);
  const result: VariantInput = {};

  if (requireTitle) {
    result.title = requiredString(body, "title", { maxLength: 200 });
  } else {
    const title = optionalString(body, "title", { maxLength: 200 });
    if (title !== undefined) {
      if (title === "") {
        throw new CommerceError(
          "invalid_data",
          "title must be a non-empty string"
        );
      }
      result.title = title;
    }
  }

  assignNullableString(result, "sku", body, "sku", 100);
  assignNullableString(result, "barcode", body, "barcode", 100);
  assignNullableString(result, "ean", body, "ean", 100);
  assignNullableString(result, "upc", body, "upc", 100);
  assignNullableString(result, "hsCode", body, "hs_code", 32);
  assignNullableString(result, "originCountry", body, "origin_country", 2);
  assignNullableString(result, "midCode", body, "mid_code", 32);
  assignNullableString(result, "material", body, "material", 100);
  assignNullableString(result, "thumbnail", body, "thumbnail", 500);

  if (body.allow_backorder !== undefined)
    result.allowBackorder = optionalBoolean(body, "allow_backorder");
  if (body.manage_inventory !== undefined)
    result.manageInventory = optionalBoolean(body, "manage_inventory");

  for (const [field, key] of [
    ["weight", "weight"],
    ["length", "length"],
    ["height", "height"],
    ["width", "width"],
  ] as const) {
    if (body[field] !== undefined) {
      result[key] = optionalNumber(body, field) ?? null;
    }
  }

  if (body.variant_rank !== undefined) {
    result.variantRank = optionalNumber(body, "variant_rank");
  }

  if (body.metadata !== undefined) {
    const metadata = optionalMetadata(body);
    if (metadata !== undefined) result.metadata = metadata;
  }

  if (body.options !== undefined) {
    result.options = parseOptionValues(body.options);
  }

  return result;
}

function parseOptionValues(value: unknown): Record<string, string> {
  const object = expectObject(value, "options");
  const result: Record<string, string> = {};

  for (const [key, raw] of Object.entries(object)) {
    if (typeof raw !== "string" || raw.trim() === "") {
      throw new CommerceError(
        "invalid_data",
        `options.${key} must be a non-empty string`
      );
    }
    result[key] = raw.trim();
  }

  return result;
}

function parseOptions(value: unknown): ParsedOption[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new CommerceError("invalid_data", "options must be an array");
  }

  const seen = new Set<string>();

  return value.map((item, index) => {
    const option = expectObject(item, `options[${index}]`);
    const title = requiredString(option, "title", { maxLength: 100 });
    const normalized = title.toLowerCase();

    if (seen.has(normalized)) {
      throw new CommerceError(
        "invalid_data",
        `Duplicate product option "${title}"`
      );
    }
    seen.add(normalized);

    const values = Array.isArray(option.values)
      ? option.values.map((entry, valueIndex) => {
          if (typeof entry !== "string" || entry.trim() === "") {
            throw new CommerceError(
              "invalid_data",
              `options[${index}].values[${valueIndex}] must be a non-empty string`
            );
          }
          return entry.trim();
        })
      : [];

    return {
      title,
      isExclusive: optionalBoolean(option, "is_exclusive") ?? false,
      values: unique(values),
    };
  });
}

function parseVariants(value: unknown): ParsedVariant[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new CommerceError("invalid_data", "variants must be an array");
  }

  return value.map((item, index) => {
    const variant = parseVariantInput(item, true);

    return {
      title: variant.title,
      ...(variant.sku !== undefined ? { sku: variant.sku ?? undefined } : {}),
      ...(variant.barcode !== undefined
        ? { barcode: variant.barcode ?? undefined }
        : {}),
      ...(variant.ean !== undefined ? { ean: variant.ean ?? undefined } : {}),
      ...(variant.upc !== undefined ? { upc: variant.upc ?? undefined } : {}),
      allowBackorder: variant.allowBackorder ?? false,
      manageInventory: variant.manageInventory ?? true,
      ...(variant.hsCode !== undefined
        ? { hsCode: variant.hsCode ?? undefined }
        : {}),
      ...(variant.originCountry !== undefined
        ? { originCountry: variant.originCountry ?? undefined }
        : {}),
      ...(variant.midCode !== undefined
        ? { midCode: variant.midCode ?? undefined }
        : {}),
      ...(variant.material !== undefined
        ? { material: variant.material ?? undefined }
        : {}),
      ...(variant.weight !== undefined
        ? { weight: variant.weight ?? undefined }
        : {}),
      ...(variant.length !== undefined
        ? { length: variant.length ?? undefined }
        : {}),
      ...(variant.height !== undefined
        ? { height: variant.height ?? undefined }
        : {}),
      ...(variant.width !== undefined
        ? { width: variant.width ?? undefined }
        : {}),
      variantRank: variant.variantRank ?? index,
      ...(variant.thumbnail !== undefined
        ? { thumbnail: variant.thumbnail ?? undefined }
        : {}),
      ...(variant.metadata !== undefined
        ? { metadata: variant.metadata }
        : {}),
      options: variant.options ?? {},
    };
  });
}

function parseImages(value: unknown): ParsedImage[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new CommerceError("invalid_data", "images must be an array");
  }

  return value.map((item, index) => {
    if (typeof item === "string") {
      const url = item.trim();
      if (!url) {
        throw new CommerceError(
          "invalid_data",
          `images[${index}] must be a non-empty URL`
        );
      }
      return { url, rank: index };
    }

    const image = expectObject(item, `images[${index}]`);
    return {
      url: requiredString(image, "url", { maxLength: 500 }),
      rank: optionalNumber(image, "rank") ?? index,
    };
  });
}

function parseStringArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be an array of strings`
    );
  }
  return unique(
    value.map((item) => (item as string).trim()).filter(Boolean)
  );
}

function assignNullableString(
  target: object,
  key: string,
  body: Record<string, unknown>,
  field: string,
  maxLength?: number
): void {
  if (body[field] === undefined) {
    return;
  }
  const value = body[field];
  const store = target as Record<string, unknown>;
  if (value === null || value === "") {
    store[key] = null;
    return;
  }
  store[key] = optionalString(body, field, { maxLength }) ?? null;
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

function isString(value: string | null): value is string {
  return typeof value === "string";
}

function unique<T>(values: T[]): T[] {
  return Array.from(new Set(values));
}
