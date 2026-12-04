import type { Metadata } from "../common/metadata";
import type { TranslationEntityType } from "./translation";
import type { PriceListStatus, PriceListType } from "./pricing-status";
import type { PriceRuleOperator } from "./pricing";

export interface CreateCategoryRequest {
  name?: string;
  handle?: string;
  description?: string;
  parent_category_id?: string;
  is_active?: boolean;
  is_internal?: boolean;
  rank?: number;
  external_id?: string;
  metadata?: Metadata;
}

/** API body of `POST /categories/:id`. All fields are untrusted and optional. */
export interface UpdateCategoryRequest {
  name?: string;
  handle?: string;
  description?: string | null;
  parent_category_id?: string | null;
  is_active?: boolean;
  is_internal?: boolean;
  rank?: number;
  external_id?: string | null;
  metadata?: Metadata;
}

export interface CreateCollectionRequest {
  title?: string;
  handle?: string;
  external_id?: string;
  metadata?: Metadata;
}

/** API body of `POST /collections/:id`. All fields are untrusted and optional. */
export interface UpdateCollectionRequest {
  title?: string;
  handle?: string;
  external_id?: string | null;
  metadata?: Metadata;
}

export interface TranslationValuesRequest {
  title?: string;
  subtitle?: string;
  description?: string;
  handle?: string;
  name?: string;
}

/** API body of `POST /translations`. Untrusted fields, all optional. */
export interface TranslationRequest {
  entity_type?: TranslationEntityType;
  entity_id?: string;
  locale?: string;
  translations?: TranslationValuesRequest | null;
}

export interface InventoryLevelCreateRequest {
  location_id?: string;
  stocked_quantity?: number;
  incoming_quantity?: number;
}

/** API body of `POST /inventory-items`. Untrusted fields, all optional. */
export interface CreateInventoryItemRequest {
  sku?: string;
  origin_country?: string;
  hs_code?: string;
  mid_code?: string;
  material?: string;
  unit_of_measure?: string;
  weight?: number;
  length?: number;
  height?: number;
  width?: number;
  requires_shipping?: boolean;
  description?: string;
  title?: string;
  thumbnail?: string;
  metadata?: Metadata;
  location_levels?: InventoryLevelCreateRequest[] | null;
}

/** API body of `POST /inventory-items/:id`. Untrusted fields, all optional. */
export interface UpdateInventoryItemRequest {
  sku?: string | null;
  origin_country?: string | null;
  hs_code?: string | null;
  mid_code?: string | null;
  material?: string | null;
  unit_of_measure?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  requires_shipping?: boolean;
  description?: string | null;
  title?: string | null;
  thumbnail?: string | null;
  metadata?: Metadata;
}

/** API body of `POST /inventory-items/:id/location-levels/:locationId`. */
export interface InventoryLevelRequest {
  location_id?: string;
  stocked_quantity?: number;
  reserved_quantity?: number;
  incoming_quantity?: number;
  metadata?: Metadata;
}

export interface StockLocationAddressRequest {
  company?: string;
  address_1?: string;
  address_2?: string;
  city?: string;
  country_code?: string;
  province?: string;
  postal_code?: string;
  phone?: string;
}

/** API body of `POST /stock-locations`. Untrusted fields, all optional. */
export interface CreateStockLocationRequest {
  name?: string;
  address?: StockLocationAddressRequest | null;
  metadata?: Metadata;
}

/** API body of `POST /stock-locations/:id`. Untrusted fields, all optional. */
export interface UpdateStockLocationRequest {
  name?: string;
  address?: StockLocationAddressRequest | null;
  metadata?: Metadata;
}

export interface CreateReservationRequest {
  inventory_item_id?: string;
  location_id?: string;
  quantity?: number;
  line_item_id?: string;
  allow_backorder?: boolean;
  raw_quantity?: Metadata | null;
  external_id?: string;
  description?: string;
  created_by?: string;
  metadata?: Metadata;
}

export interface VariantInventoryLinkRequest {
  inventory_item_id?: string;
  required_quantity?: number;
}

export interface PriceRuleRequest {
  attribute?: string;
  value?: string;
  operator?: PriceRuleOperator;
  priority?: number;
}

/** One entry of a price-list `rules` array payload. */
export interface PriceListRuleRequest {
  attribute?: string;
  value?: string | string[];
}

/**
 * Price-list `rules` may also be an object keyed by supported attribute. The
 * supported set is closed, so the object form has a concrete shape.
 */
export interface PriceListRulesObjectRequest {
  "region.id"?: string | string[];
  currency_code?: string | string[];
  "customer.id"?: string | string[];
  "customer.groups.id"?: string | string[];
}

export interface CreatePriceRequest {
  currency_code?: string;
  amount?: number;
  title?: string;
  price_list_id?: string;
  min_quantity?: number;
  max_quantity?: number;
  rules?: PriceRuleRequest[] | null;
}

/** API body of `POST /prices/:id`. Untrusted fields, all optional. */
export interface UpdatePriceRequest {
  currency_code?: string;
  amount?: number;
  title?: string | null;
  price_list_id?: string | null;
  min_quantity?: number | null;
  max_quantity?: number | null;
  rules?: PriceRuleRequest[] | null;
}

export interface CreatePriceListRequest {
  title?: string;
  description?: string;
  status?: PriceListStatus;
  type?: PriceListType;
  starts_at?: string;
  ends_at?: string;
  metadata?: Metadata;
  rules?: PriceListRuleRequest[] | PriceListRulesObjectRequest | null;
}

/** API body of `POST /price-lists/:id`. All fields are untrusted and optional. */
export interface UpdatePriceListRequest {
  title?: string;
  description?: string | null;
  status?: PriceListStatus;
  type?: PriceListType;
  starts_at?: string | null;
  ends_at?: string | null;
  metadata?: Metadata;
  rules?: PriceListRuleRequest[] | PriceListRulesObjectRequest | null;
}
