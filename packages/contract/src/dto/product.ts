import type { Metadata } from "../common/metadata";
import type { ProductVariantInventoryItemDTO } from "./inventory";
import type { PriceDTO } from "./pricing";
import type { ProductStatus } from "./catalog-status";

export interface ProductTypeDTO {
  id: string;
  value: string;
  external_id: string | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}

export interface ProductCollectionDTO {
  id: string;
  title: string;
  handle: string;
  external_id: string | null;
  metadata: Metadata;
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
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}

export interface ProductTagDTO {
  id: string;
  value: string;
  external_id: string | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}

export interface ProductOptionValueDTO {
  id: string;
  option_id: string;
  value: string;
  rank: number;
  metadata: Metadata;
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
  metadata: Metadata;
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
  status: ProductStatus;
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
  metadata: Metadata;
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
