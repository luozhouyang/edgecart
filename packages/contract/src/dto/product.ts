import type { Metadata } from "../common/metadata";
import type { ProductVariantInventoryItemDTO } from "./inventory";
import type { PriceDTO } from "./pricing";
import type { ProductStatus } from "./catalog-status";

export interface ProductTypeDTO {
  id: string;
  value: string;
  externalId: string | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface ProductCollectionDTO {
  id: string;
  title: string;
  handle: string;
  externalId: string | null;
  metadata: Metadata;
  /** Public storefront metafields keyed by `namespace.key`. */
  metafields: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface ProductCategoryDTO {
  id: string;
  name: string;
  description: string | null;
  handle: string;
  mpath: string | null;
  isActive: boolean;
  isInternal: boolean;
  rank: number;
  externalId: string | null;
  parentCategoryId: string | null;
  metadata: Metadata;
  /** Public storefront metafields keyed by `namespace.key`. */
  metafields: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface ProductTagDTO {
  id: string;
  value: string;
  externalId: string | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface ProductOptionValueDTO {
  id: string;
  optionId: string;
  value: string;
  rank: number;
  metadata: Metadata;
}

export interface CalculatedPriceDTO {
  calculatedAmount: number;
  originalAmount: number;
  currencyCode: string;
  priceListId: string | null;
  priceListType: string | null;
}

export interface ProductOptionDTO {
  id: string;
  title: string;
  isExclusive: boolean;
  metadata: Metadata;
  values: ProductOptionValueDTO[];
}

export interface ProductImageDTO {
  id: string;
  url: string;
  rank: number;
  metadata: Metadata;
}

export interface ProductVariantDTO {
  id: string;
  productId: string;
  title: string;
  sku: string | null;
  barcode: string | null;
  ean: string | null;
  upc: string | null;
  allowBackorder: boolean;
  manageInventory: boolean;
  hsCode: string | null;
  originCountry: string | null;
  midCode: string | null;
  material: string | null;
  weight: number | null;
  length: number | null;
  height: number | null;
  width: number | null;
  variantRank: number;
  thumbnail: string | null;
  metadata: Metadata;
  /** Public storefront metafields keyed by `namespace.key`. */
  metafields: Metadata;
  options: ProductOptionValueDTO[];
  prices: PriceDTO[];
  calculatedPrice: CalculatedPriceDTO | null;
  inventoryItems: ProductVariantInventoryItemDTO[];
  inventoryQuantity: number | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface ProductDTO {
  id: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  handle: string;
  isGiftcard: boolean;
  status: ProductStatus;
  thumbnail: string | null;
  weight: number | null;
  length: number | null;
  height: number | null;
  width: number | null;
  originCountry: string | null;
  hsCode: string | null;
  midCode: string | null;
  material: string | null;
  discountable: boolean;
  externalId: string | null;
  typeId: string | null;
  collectionId: string | null;
  metadata: Metadata;
  /** Public storefront metafields keyed by `namespace.key`. */
  metafields: Metadata;
  type: ProductTypeDTO | null;
  collection: ProductCollectionDTO | null;
  options: ProductOptionDTO[];
  images: ProductImageDTO[];
  tags: ProductTagDTO[];
  categories: ProductCategoryDTO[];
  variants: ProductVariantDTO[];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}
