import type { ApiKeyType } from "./api-key";
import type { Metadata } from "../common/metadata";
import type { StoreStatus } from "./store";
import type { TaxRateRuleReference } from "./tax-status";

export interface CreateApiKeyRequest {
  title?: string;
  type?: ApiKeyType;
  salesChannelIds?: string[];
}

export interface CustomerAddressRequest {
  addressName?: string | null;
  isDefaultShipping?: boolean;
  isDefaultBilling?: boolean;
  company?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  countryCode?: string | null;
  province?: string | null;
  postalCode?: string | null;
  phone?: string | null;
  metadata?: Metadata;
}

/** Raw customer create payload; untrusted, so every field is optional. */
export interface CreateCustomerRequest {
  companyName?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  hasAccount?: boolean;
  createdBy?: string;
  authUserId?: string;
  metadata?: Metadata;
  addresses?: CustomerAddressRequest[];
}

/** Raw customer update payload; untrusted, so every field is optional. */
export interface UpdateCustomerRequest {
  companyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  hasAccount?: boolean;
  authUserId?: string | null;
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
  isDisabled?: boolean;
  metadata?: Metadata;
}

export interface CreateRegionRequest {
  name?: string;
  currencyCode?: string;
  automaticTaxes?: boolean;
  countries?: string[];
  metadata?: Metadata;
}

/** Raw region update payload; untrusted, so every field is optional. */
export interface UpdateRegionRequest {
  name?: string;
  currencyCode?: string;
  automaticTaxes?: boolean;
  countries?: string[];
  metadata?: Metadata;
}

export interface CreateStoreRequest {
  name?: string;
  handle?: string;
  domain?: string;
  description?: string;
  logoUrl?: string;
  status?: StoreStatus;
  timezone?: string;
  currencyCode?: string;
  localeCode?: string;
  metadata?: Metadata;
}

/** Raw store update payload; every field is optional because it is untrusted. */
export interface UpdateStoreRequest {
  name?: string;
  handle?: string;
  domain?: string;
  description?: string;
  logoUrl?: string;
  status?: StoreStatus;
  timezone?: string;
  defaultRegionId?: string;
  defaultSalesChannelId?: string;
  defaultLocationId?: string;
  metadata?: Metadata;
}

export interface CreateTaxRegionRequest {
  countryCode?: string;
  provinceCode?: string;
  providerId?: string;
  metadata?: Metadata;
}

/** Raw tax rate create payload; untrusted, so every field is optional. */
export interface CreateTaxRateRequest {
  taxRegionId?: string;
  rate?: number;
  name?: string;
  code?: string;
  isDefault?: boolean;
  isCombinable?: boolean;
  metadata?: Metadata;
}

/** Raw tax rate rule create payload; untrusted, so every field is optional. */
export interface CreateTaxRateRuleRequest {
  taxRateId?: string;
  reference?: TaxRateRuleReference;
  referenceId?: string;
  metadata?: Metadata;
}
