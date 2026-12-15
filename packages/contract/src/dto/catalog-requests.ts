import type { Metadata } from "../common/metadata";
import type { TranslationEntityType } from "./translation";
import type { PriceListStatus, PriceListType } from "./pricing-status";
import type { PriceRuleOperator } from "./pricing";

export interface CreateCategoryRequest {
  name?: string;
  handle?: string;
  description?: string;
  parentCategoryId?: string;
  isActive?: boolean;
  isInternal?: boolean;
  rank?: number;
  externalId?: string;
  metadata?: Metadata;
}

/** API body of `POST /categories/:id`. All fields are untrusted and optional. */
export interface UpdateCategoryRequest {
  name?: string;
  handle?: string;
  description?: string | null;
  parentCategoryId?: string | null;
  isActive?: boolean;
  isInternal?: boolean;
  rank?: number;
  externalId?: string | null;
  metadata?: Metadata;
  updatedAt?: string;
}

export interface CreateCollectionRequest {
  title?: string;
  handle?: string;
  externalId?: string;
  metadata?: Metadata;
}

/** API body of `POST /collections/:id`. All fields are untrusted and optional. */
export interface UpdateCollectionRequest {
  title?: string;
  handle?: string;
  externalId?: string | null;
  metadata?: Metadata;
  updatedAt?: string;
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
  entityType?: TranslationEntityType;
  entityId?: string;
  locale?: string;
  translations?: TranslationValuesRequest | null;
}

export interface InventoryLevelCreateRequest {
  locationId?: string;
  stockedQuantity?: number;
  incomingQuantity?: number;
}

/** API body of `POST /inventory-items`. Untrusted fields, all optional. */
export interface CreateInventoryItemRequest {
  sku?: string;
  originCountry?: string;
  hsCode?: string;
  midCode?: string;
  material?: string;
  unitOfMeasure?: string;
  weight?: number;
  length?: number;
  height?: number;
  width?: number;
  requiresShipping?: boolean;
  description?: string;
  title?: string;
  thumbnail?: string;
  metadata?: Metadata;
  locationLevels?: InventoryLevelCreateRequest[] | null;
}

/** API body of `POST /inventory-items/:id`. Untrusted fields, all optional. */
export interface UpdateInventoryItemRequest {
  sku?: string | null;
  originCountry?: string | null;
  hsCode?: string | null;
  midCode?: string | null;
  material?: string | null;
  unitOfMeasure?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  requiresShipping?: boolean;
  description?: string | null;
  title?: string | null;
  thumbnail?: string | null;
  metadata?: Metadata;
}

/** API body of `POST /inventory-items/:id/location-levels/:locationId/adjust`. */
export interface AdjustInventoryLevelRequest {
  delta?: number;
}

/** API body of `POST /inventory-items/:id/location-levels/:locationId`. */
export interface InventoryLevelRequest {
  locationId?: string;
  stockedQuantity?: number;
  reservedQuantity?: number;
  incomingQuantity?: number;
  metadata?: Metadata;
}

export interface StockLocationAddressRequest {
  company?: string;
  address1?: string;
  address2?: string;
  city?: string;
  countryCode?: string;
  province?: string;
  postalCode?: string;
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
  inventoryItemId?: string;
  locationId?: string;
  quantity?: number;
  lineItemId?: string;
  allowBackorder?: boolean;
  rawQuantity?: Metadata | null;
  externalId?: string;
  description?: string;
  createdBy?: string;
  metadata?: Metadata;
}

export interface VariantInventoryLinkRequest {
  inventoryItemId?: string;
  requiredQuantity?: number;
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
 * supported set is closed, so the object form has a concrete shape. Keys are
 * attribute identifiers, not DTO field names, so they keep their canonical
 * snake_case spelling.
 */
export interface PriceListRulesObjectRequest {
  "region.id"?: string | string[];
  "currency_code"?: string | string[];
  "customer.id"?: string | string[];
  "customer.groups.id"?: string | string[];
}

export interface CreatePriceRequest {
  currencyCode?: string;
  amount?: number;
  title?: string;
  priceListId?: string;
  minQuantity?: number;
  maxQuantity?: number;
  rules?: PriceRuleRequest[] | null;
}

/** API body of `POST /prices/:id`. Untrusted fields, all optional. */
export interface UpdatePriceRequest {
  currencyCode?: string;
  amount?: number;
  title?: string | null;
  priceListId?: string | null;
  minQuantity?: number | null;
  maxQuantity?: number | null;
  rules?: PriceRuleRequest[] | null;
}

export interface CreatePriceListRequest {
  title?: string;
  description?: string;
  status?: PriceListStatus;
  type?: PriceListType;
  startsAt?: string;
  endsAt?: string;
  metadata?: Metadata;
  rules?: PriceListRuleRequest[] | PriceListRulesObjectRequest | null;
}

/** API body of `POST /price-lists/:id`. All fields are untrusted and optional. */
export interface UpdatePriceListRequest {
  title?: string;
  description?: string | null;
  status?: PriceListStatus;
  type?: PriceListType;
  startsAt?: string | null;
  endsAt?: string | null;
  metadata?: Metadata;
  rules?: PriceListRuleRequest[] | PriceListRulesObjectRequest | null;
}
