import type { Metadata } from "../common/metadata";

export interface InventoryLevelDTO {
  id: string;
  inventory_item_id: string;
  location_id: string;
  stocked_quantity: number;
  reserved_quantity: number;
  incoming_quantity: number;
  available_quantity: number;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}

export interface InventoryItemDTO {
  id: string;
  sku: string | null;
  origin_country: string | null;
  hs_code: string | null;
  mid_code: string | null;
  material: string | null;
  unit_of_measure: string | null;
  weight: number | null;
  length: number | null;
  height: number | null;
  width: number | null;
  requires_shipping: boolean;
  description: string | null;
  title: string | null;
  thumbnail: string | null;
  metadata: Metadata;
  location_levels: InventoryLevelDTO[];
  created_at: string;
  updated_at: string;
}

export interface ProductVariantInventoryItemDTO {
  variant_id: string;
  inventory_item_id: string;
  required_quantity: number;
  inventory_item: InventoryItemDTO | null;
}

export interface StockLocationAddressDTO {
  id: string;
  company: string | null;
  address_1: string | null;
  address_2: string | null;
  city: string | null;
  country_code: string | null;
  province: string | null;
  postal_code: string | null;
  phone: string | null;
  metadata: Metadata;
}

export interface StockLocationDTO {
  id: string;
  name: string;
  address_id: string | null;
  address: StockLocationAddressDTO | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}

export interface ReservationItemDTO {
  id: string;
  inventory_item_id: string;
  line_item_id: string | null;
  location_id: string;
  quantity: number;
  allow_backorder: boolean;
  external_id: string | null;
  description: string | null;
  created_by: string | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}
