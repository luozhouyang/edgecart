import type { Metadata } from "../common/metadata";
import type { ProductStatus } from "./catalog-status";

/** API body of `POST /products`. All fields are untrusted and optional. */
export interface CreateProductRequest {
  title?: string;
  handle?: string;
  subtitle?: string;
  description?: string;
  is_giftcard?: boolean;
  status?: ProductStatus;
  thumbnail?: string;
  weight?: number;
  length?: number;
  height?: number;
  width?: number;
  origin_country?: string;
  hs_code?: string;
  mid_code?: string;
  material?: string;
  discountable?: boolean;
  external_id?: string;
  type_id?: string;
  collection_id?: string;
  metadata?: Metadata;
  options?: ProductOptionRequest[] | null;
  variants?: VariantRequest[] | null;
  images?: (string | ProductImageRequest)[] | null;
  tags?: string[] | null;
  category_ids?: string[] | null;
  sales_channel_ids?: string[] | null;
}

/** API body of `POST /products/:id`. All fields are untrusted and optional. */
export interface UpdateProductRequest {
  title?: string;
  handle?: string;
  subtitle?: string | null;
  description?: string | null;
  is_giftcard?: boolean;
  status?: ProductStatus;
  thumbnail?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  origin_country?: string | null;
  hs_code?: string | null;
  mid_code?: string | null;
  material?: string | null;
  discountable?: boolean;
  external_id?: string | null;
  type_id?: string | null;
  collection_id?: string | null;
  metadata?: Metadata;
  images?: (string | ProductImageRequest)[] | null;
  tags?: string[] | null;
  category_ids?: string[] | null;
  sales_channel_ids?: string[] | null;
}

/** One entry of the nested `options` array on product create. */
export interface ProductOptionRequest {
  title?: string;
  is_exclusive?: boolean;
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
  allow_backorder?: boolean;
  manage_inventory?: boolean;
  hs_code?: string | null;
  origin_country?: string | null;
  mid_code?: string | null;
  material?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  variant_rank?: number;
  thumbnail?: string | null;
  metadata?: Metadata;
  options?: VariantOptionsRequest | null;
}
