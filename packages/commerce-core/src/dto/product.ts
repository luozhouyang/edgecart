import type { InferSelectModel } from "drizzle-orm";
import type { CalculatedPriceDTO, Metadata, ProductCategoryDTO, ProductCollectionDTO, ProductDTO, ProductImageDTO, ProductOptionDTO, ProductOptionValueDTO, ProductTagDTO, ProductTypeDTO, ProductVariantDTO, ProductVariantInventoryItemDTO, PriceDTO } from "@edgecart/contract";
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
} from "../schemas/catalog";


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


export function toProductTypeDTO(row: ProductTypeRow): ProductTypeDTO {
  return {
    id: row.id,
    value: row.value,
    externalId: row.externalId ?? null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toProductCollectionDTO(
  row: ProductCollectionRow,
  metafields: Record<string, unknown> = {}
): ProductCollectionDTO {
  return {
    id: row.id,
    title: row.title,
    handle: row.handle,
    externalId: row.externalId ?? null,
    metadata: row.metadata ?? {},
    metafields: metafields as Metadata,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toProductCategoryDTO(
  row: ProductCategoryRow,
  metafields: Record<string, unknown> = {}
): ProductCategoryDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    handle: row.handle,
    mpath: row.mpath ?? null,
    isActive: row.isActive,
    isInternal: row.isInternal,
    rank: row.rank,
    externalId: row.externalId ?? null,
    parentCategoryId: row.parentCategoryId ?? null,
    metadata: row.metadata ?? {},
    metafields: metafields as Metadata,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toProductTagDTO(row: ProductTagRow): ProductTagDTO {
  return {
    id: row.id,
    value: row.value,
    externalId: row.externalId ?? null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toProductOptionValueDTO(
  row: ProductOptionValueRow
): ProductOptionValueDTO {
  return {
    id: row.id,
    optionId: row.optionId,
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
  calculatedPrice: CalculatedPriceDTO | null = null,
  metafields: Record<string, unknown> = {}
): ProductVariantDTO {
  return {
    id: row.id,
    productId: row.productId,
    title: row.title,
    sku: row.sku ?? null,
    barcode: row.barcode ?? null,
    ean: row.ean ?? null,
    upc: row.upc ?? null,
    allowBackorder: row.allowBackorder,
    manageInventory: row.manageInventory,
    hsCode: row.hsCode ?? null,
    originCountry: row.originCountry ?? null,
    midCode: row.midCode ?? null,
    material: row.material ?? null,
    weight: row.weight ?? null,
    length: row.length ?? null,
    height: row.height ?? null,
    width: row.width ?? null,
    variantRank: row.variantRank,
    thumbnail: row.thumbnail ?? null,
    metadata: row.metadata ?? {},
    metafields: metafields as Metadata,
    options,
    prices,
    calculatedPrice: calculatedPrice,
    inventoryItems: inventoryItems,
    inventoryQuantity: computeInventoryQuantity(row, inventoryItems),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: iso(row.deletedAt),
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
  metafields: Map<string, Record<string, unknown>>;
  variantMetafields: Map<string, Record<string, unknown>>;
  collectionMetafields: Map<string, Record<string, unknown>>;
  categoryMetafields: Map<string, Record<string, unknown>>;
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
      isExclusive: option.isExclusive,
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
        relations.variantCalculatedPrices.get(variant.id) ?? null,
        relations.variantMetafields.get(variant.id) ?? {}
      );
    });

  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle ?? null,
    description: row.description ?? null,
    handle: row.handle,
    isGiftcard: row.isGiftcard,
    status: row.status,
    thumbnail: row.thumbnail ?? null,
    weight: row.weight ?? null,
    length: row.length ?? null,
    height: row.height ?? null,
    width: row.width ?? null,
    originCountry: row.originCountry ?? null,
    hsCode: row.hsCode ?? null,
    midCode: row.midCode ?? null,
    material: row.material ?? null,
    discountable: row.discountable,
    externalId: row.externalId ?? null,
    typeId: row.typeId ?? null,
    collectionId: row.collectionId ?? null,
    metadata: row.metadata ?? {},
    metafields: (relations.metafields.get(row.id) ?? {}) as Metadata,
    type: typeRow ? toProductTypeDTO(typeRow) : null,
    collection: collectionRow
      ? toProductCollectionDTO(
          collectionRow,
          relations.collectionMetafields.get(collectionRow.id) ?? {}
        )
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
      .map((link) =>
        toProductCategoryDTO(
          link.category,
          relations.categoryMetafields.get(link.category.id) ?? {}
        )
      ),
    variants,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: iso(row.deletedAt),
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
    if (!link.inventoryItem) {
      continue;
    }
    const available = link.inventoryItem.locationLevels.reduce(
      (sum, level) => sum + level.availableQuantity,
      0
    );
    const required = Math.max(1, link.requiredQuantity);
    minimum = Math.min(minimum, Math.floor(available / required));
  }

  return Number.isFinite(minimum) ? Math.max(0, minimum) : null;
}
