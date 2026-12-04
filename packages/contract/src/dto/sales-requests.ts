import type { ApiKeyType } from "./api-key";
import type { Metadata } from "../common/metadata";
import type { StoreStatus } from "./store";
import type { TaxRateRuleReference } from "./tax-status";

export interface CreateApiKeyRequest {
  title?: string;
  type?: ApiKeyType;
  sales_channel_ids?: string[];
}

export interface CustomerAddressRequest {
  address_name?: string | null;
  is_default_shipping?: boolean;
  is_default_billing?: boolean;
  company?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  address_1?: string | null;
  address_2?: string | null;
  city?: string | null;
  country_code?: string | null;
  province?: string | null;
  postal_code?: string | null;
  phone?: string | null;
  metadata?: Metadata;
}

/** Raw customer create payload; untrusted, so every field is optional. */
export interface CreateCustomerRequest {
  company_name?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  phone?: string;
  has_account?: boolean;
  created_by?: string;
  auth_user_id?: string;
  metadata?: Metadata;
  addresses?: CustomerAddressRequest[];
}

/** Raw customer update payload; untrusted, so every field is optional. */
export interface UpdateCustomerRequest {
  company_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  phone?: string | null;
  has_account?: boolean;
  auth_user_id?: string | null;
  metadata?: Metadata;
}

export interface CreateCustomerGroupRequest {
  name?: string;
  metadata?: Metadata;
}

/** Raw customer group update payload; untrusted, so every field is optional. */
export interface UpdateCustomerGroupRequest {
  name?: string;
  metadata?: Metadata;
}

/** Raw membership update payload; untrusted, so every field is optional. */
export interface UpdateCustomerGroupMembersRequest {
  add?: string[];
  remove?: string[];
}

export interface CreateSalesChannelRequest {
  name?: string;
  description?: string;
  is_disabled?: boolean;
  metadata?: Metadata;
}

export interface CreateRegionRequest {
  name?: string;
  currency_code?: string;
  automatic_taxes?: boolean;
  countries?: string[];
  metadata?: Metadata;
}

/** Raw region update payload; untrusted, so every field is optional. */
export interface UpdateRegionRequest {
  name?: string;
  currency_code?: string;
  automatic_taxes?: boolean;
  countries?: string[];
  metadata?: Metadata;
}

export interface CreateStoreRequest {
  name?: string;
  handle?: string;
  domain?: string;
  description?: string;
  logo_url?: string;
  status?: StoreStatus;
  timezone?: string;
  currency_code?: string;
  locale_code?: string;
  metadata?: Metadata;
}

/** Raw store update payload; every field is optional because it is untrusted. */
export interface UpdateStoreRequest {
  name?: string;
  handle?: string;
  domain?: string;
  description?: string;
  logo_url?: string;
  status?: StoreStatus;
  timezone?: string;
  default_region_id?: string;
  default_sales_channel_id?: string;
  default_location_id?: string;
  metadata?: Metadata;
}

export interface CreateTaxRegionRequest {
  country_code?: string;
  province_code?: string;
  provider_id?: string;
  metadata?: Metadata;
}

/** Raw tax rate create payload; untrusted, so every field is optional. */
export interface CreateTaxRateRequest {
  tax_region_id?: string;
  rate?: number;
  name?: string;
  code?: string;
  is_default?: boolean;
  is_combinable?: boolean;
  metadata?: Metadata;
}

/** Raw tax rate rule create payload; untrusted, so every field is optional. */
export interface CreateTaxRateRuleRequest {
  tax_rate_id?: string;
  reference?: TaxRateRuleReference;
  reference_id?: string;
  metadata?: Metadata;
}
