import type { Metadata } from "../common/metadata";
import type { ProductStatus } from "./catalog-status";

/** API body of `POST /products`. All fields are untrusted and optional. */
export interface CreateProductRequest {
  title?: string;
  handle?: string;
  subtitle?: string;
  description?: string;
  isGiftcard?: boolean;
  status?: ProductStatus;
  thumbnail?: string;
  weight?: number;
  length?: number;
  height?: number;
  width?: number;
  originCountry?: string;
  hsCode?: string;
  midCode?: string;
  material?: string;
  discountable?: boolean;
  externalId?: string;
  typeId?: string;
  collectionId?: string;
  metadata?: Metadata;
  options?: ProductOptionRequest[] | null;
  variants?: VariantRequest[] | null;
  images?: (string | ProductImageRequest)[] | null;
  tags?: string[] | null;
  categoryIds?: string[] | null;
  salesChannelIds?: string[] | null;
}

/** API body of `POST /products/:id`. All fields are untrusted and optional. */
export interface UpdateProductRequest {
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
  images?: (string | ProductImageRequest)[] | null;
  tags?: string[] | null;
  categoryIds?: string[] | null;
  salesChannelIds?: string[] | null;
}

/** One entry of the nested `options` array on product create. */
export interface ProductOptionRequest {
  title?: string;
  isExclusive?: boolean;
  values?: string[] | null;
}

/** One entry of the nested `images` array; a bare string is a URL. */
export interface ProductImageRequest {
  url?: string;
  rank?: number;
}

/**
 * API `options` map on a variant: option title -> selected value. Titles are
 * merchant-defined, so only the value side can be typed; every entry is still
 * validated as a non-empty string.
 */
export interface VariantOptionsRequest {
  [optionTitle: string]: string;
}

/** API body of variant create/update and a nested product variant. */
export interface VariantRequest {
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
  options?: VariantOptionsRequest | null;
}
