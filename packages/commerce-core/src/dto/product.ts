import type { InferSelectModel } from "drizzle-orm";
import type {
  product,
  productCategory,
  productCollection,
  productImage,
  productOption,
  productOptionValue,
  productTag,
  productType,
  productVariant,
} from "../schema/catalog";
import type { ProductVariantInventoryItemDTO } from "./inventory";
import type { PriceDTO } from "./pricing";

export type ProductRow = InferSelectModel<typeof product>;
export type ProductVariantRow = InferSelectModel<typeof productVariant>;
export type ProductOptionRow = InferSelectModel<typeof productOption>;
export type ProductOptionValueRow = InferSelectModel<typeof productOptionValue>;
export type ProductImageRow = InferSelectModel<typeof productImage>;
export type ProductCategoryRow = InferSelectModel<typeof productCategory>;
export type ProductCollectionRow = InferSelectModel<typeof productCollection>;
export type ProductTagRow = InferSelectModel<typeof productTag>;
export type ProductTypeRow = InferSelectModel<typeof productType>;

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export interface ProductTypeDTO {
  id: string;
  value: string;
  external_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ProductCollectionDTO {
  id: string;
  title: string;
  handle: string;
  external_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ProductCategoryDTO {
  id: string;
  name: string;
  description: string | null;
  handle: string;
  mpath: string | null;
  is_active: boolean;
  is_internal: boolean;
  rank: number;
  external_id: string | null;
  parent_category_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ProductTagDTO {
  id: string;
  value: string;
  external_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ProductOptionValueDTO {
  id: string;
  option_id: string;
  value: string;
  rank: number;
  metadata: Record<string, unknown>;
}

export interface CalculatedPriceDTO {
  calculated_amount: number;
  original_amount: number;
  currency_code: string;
  price_list_id: string | null;
  price_list_type: string | null;
}

export interface ProductOptionDTO {
  id: string;
  title: string;
  is_exclusive: boolean;
  metadata: Record<string, unknown>;
  values: ProductOptionValueDTO[];
}

export interface ProductImageDTO {
  id: string;
  url: string;
  rank: number;
  metadata: Record<string, unknown>;
}

export interface ProductVariantDTO {
  id: string;
  product_id: string;
  title: string;
  sku: string | null;
  barcode: string | null;
  ean: string | null;
  upc: string | null;
  allow_backorder: boolean;
  manage_inventory: boolean;
  hs_code: string | null;
  origin_country: string | null;
  mid_code: string | null;
  material: string | null;
  weight: number | null;
  length: number | null;
  height: number | null;
  width: number | null;
  variant_rank: number;
  thumbnail: string | null;
  metadata: Record<string, unknown>;
  options: ProductOptionValueDTO[];
  prices: PriceDTO[];
  calculated_price: CalculatedPriceDTO | null;
  inventory_items: ProductVariantInventoryItemDTO[];
  inventory_quantity: number | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface ProductDTO {
  id: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  handle: string;
  is_giftcard: boolean;
  status: ProductRow["status"];
  thumbnail: string | null;
  weight: number | null;
  length: number | null;
  height: number | null;
  width: number | null;
  origin_country: string | null;
  hs_code: string | null;
  mid_code: string | null;
  material: string | null;
  discountable: boolean;
  external_id: string | null;
  type_id: string | null;
  collection_id: string | null;
  metadata: Record<string, unknown>;
  type: ProductTypeDTO | null;
  collection: ProductCollectionDTO | null;
  options: ProductOptionDTO[];
  images: ProductImageDTO[];
  tags: ProductTagDTO[];
  categories: ProductCategoryDTO[];
  variants: ProductVariantDTO[];
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export function toProductTypeDTO(row: ProductTypeRow): ProductTypeDTO {
  return {
    id: row.id,
    value: row.value,
    external_id: row.externalId ?? null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toProductCollectionDTO(
  row: ProductCollectionRow
): ProductCollectionDTO {
  return {
    id: row.id,
    title: row.title,
    handle: row.handle,
    external_id: row.externalId ?? null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toProductCategoryDTO(
  row: ProductCategoryRow
): ProductCategoryDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    handle: row.handle,
    mpath: row.mpath ?? null,
    is_active: row.isActive,
    is_internal: row.isInternal,
    rank: row.rank,
    external_id: row.externalId ?? null,
    parent_category_id: row.parentCategoryId ?? null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toProductTagDTO(row: ProductTagRow): ProductTagDTO {
  return {
    id: row.id,
    value: row.value,
    external_id: row.externalId ?? null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toProductOptionValueDTO(
  row: ProductOptionValueRow
): ProductOptionValueDTO {
  return {
    id: row.id,
    option_id: row.optionId,
    value: row.value,
    rank: row.rank,
    metadata: row.metadata ?? {},
  };
}

export function toProductImageDTO(row: ProductImageRow): ProductImageDTO {
  return {
    id: row.id,
    url: row.url,
    rank: row.rank,
    metadata: row.metadata ?? {},
  };
}

export function toProductVariantDTO(
  row: ProductVariantRow,
  options: ProductOptionValueDTO[],
  prices: PriceDTO[] = [],
  inventoryItems: ProductVariantInventoryItemDTO[] = [],
  calculatedPrice: CalculatedPriceDTO | null = null
): ProductVariantDTO {
  return {
    id: row.id,
    product_id: row.productId,
    title: row.title,
    sku: row.sku ?? null,
    barcode: row.barcode ?? null,
    ean: row.ean ?? null,
    upc: row.upc ?? null,
    allow_backorder: row.allowBackorder,
    manage_inventory: row.manageInventory,
    hs_code: row.hsCode ?? null,
    origin_country: row.originCountry ?? null,
    mid_code: row.midCode ?? null,
    material: row.material ?? null,
    weight: row.weight ?? null,
    length: row.length ?? null,
    height: row.height ?? null,
    width: row.width ?? null,
    variant_rank: row.variantRank,
    thumbnail: row.thumbnail ?? null,
    metadata: row.metadata ?? {},
    options,
    prices,
    calculated_price: calculatedPrice,
    inventory_items: inventoryItems,
    inventory_quantity: computeInventoryQuantity(row, inventoryItems),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    deleted_at: iso(row.deletedAt),
  };
}

export interface ProductRelations {
  variants: ProductVariantRow[];
  options: ProductOptionRow[];
  optionValues: ProductOptionValueRow[];
  variantOptions: { variantId: string; optionValueId: string }[];
  variantPrices: Map<string, PriceDTO[]>;
  variantCalculatedPrices: Map<string, CalculatedPriceDTO>;
  variantInventoryItems: Map<string, ProductVariantInventoryItemDTO[]>;
  images: ProductImageRow[];
  tags: { productId: string; tag: ProductTagRow }[];
  categories: { productId: string; category: ProductCategoryRow }[];
  types: Map<string, ProductTypeRow>;
  collections: Map<string, ProductCollectionRow>;
}

export function toProductDTO(
  row: ProductRow,
  relations: ProductRelations
): ProductDTO {
  const options = relations.options
    .filter((option) => option.productId === row.id)
    .map((option) => ({
      id: option.id,
      title: option.title,
      is_exclusive: option.isExclusive,
      metadata: option.metadata ?? {},
      values: relations.optionValues
        .filter((value) => value.optionId === option.id)
        .map(toProductOptionValueDTO),
    }));

  const optionValueById = new Map(
    relations.optionValues.map((value) => [value.id, value])
  );

  const typeRow = row.typeId
    ? relations.types.get(row.typeId)
    : undefined;
  const collectionRow = row.collectionId
    ? relations.collections.get(row.collectionId)
    : undefined;

  const variants = relations.variants
    .filter((variant) => variant.productId === row.id)
    .map((variant) => {
      const optionValueIds = relations.variantOptions
        .filter((link) => link.variantId === variant.id)
        .map((link) => link.optionValueId);

      return toProductVariantDTO(
        variant,
        optionValueIds
          .map((id) => optionValueById.get(id))
          .filter((value): value is ProductOptionValueRow => Boolean(value))
          .map(toProductOptionValueDTO),
        relations.variantPrices.get(variant.id) ?? [],
        relations.variantInventoryItems.get(variant.id) ?? [],
        relations.variantCalculatedPrices.get(variant.id) ?? null
      );
    });

  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle ?? null,
    description: row.description ?? null,
    handle: row.handle,
    is_giftcard: row.isGiftcard,
    status: row.status,
    thumbnail: row.thumbnail ?? null,
    weight: row.weight ?? null,
    length: row.length ?? null,
    height: row.height ?? null,
    width: row.width ?? null,
    origin_country: row.originCountry ?? null,
    hs_code: row.hsCode ?? null,
    mid_code: row.midCode ?? null,
    material: row.material ?? null,
    discountable: row.discountable,
    external_id: row.externalId ?? null,
    type_id: row.typeId ?? null,
    collection_id: row.collectionId ?? null,
    metadata: row.metadata ?? {},
    type: typeRow ? toProductTypeDTO(typeRow) : null,
    collection: collectionRow
      ? toProductCollectionDTO(collectionRow)
      : null,
    options,
    images: relations.images
      .filter((image) => image.productId === row.id)
      .map(toProductImageDTO),
    tags: relations.tags
      .filter((link) => link.productId === row.id)
      .map((link) => toProductTagDTO(link.tag)),
    categories: relations.categories
      .filter((link) => link.productId === row.id)
      .map((link) => toProductCategoryDTO(link.category)),
    variants,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    deleted_at: iso(row.deletedAt),
  };
}

function computeInventoryQuantity(
  row: ProductVariantRow,
  inventoryItems: ProductVariantInventoryItemDTO[]
): number | null {
  if (!row.manageInventory || inventoryItems.length === 0) {
    return null;
  }

  let minimum = Number.POSITIVE_INFINITY;

  for (const link of inventoryItems) {
    if (!link.inventory_item) {
      continue;
    }
    const available = link.inventory_item.location_levels.reduce(
      (sum, level) => sum + level.available_quantity,
      0
    );
    const required = Math.max(1, link.required_quantity);
    minimum = Math.min(minimum, Math.floor(available / required));
  }

  return Number.isFinite(minimum) ? Math.max(0, minimum) : null;
}
