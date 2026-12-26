import type { Metadata } from "../common/metadata";

export type StoreStatus = "active" | "inactive" | "suspended";

export type StoreRole = "owner" | "admin" | "member" | "viewer";

export interface StoreBootstrapResponse {
  store: StoreDTO;
  role: StoreRole;
  created: boolean;
  isPlatformAdmin: boolean;
}

export interface StoreCurrencyDTO {
  id: string;
  currencyCode: string;
  isDefault: boolean;
}

export interface StoreLocaleDTO {
  id: string;
  localeCode: string;
  isDefault: boolean;
}

/** Raw store-locale create payload; untrusted, so the field is optional. */
export interface CreateStoreLocaleRequest {
  localeCode?: string;
}

export interface StoreDTO {
  id: string;
  name: string;
  handle: string;
  domain: string | null;
  description: string | null;
  logoUrl: string | null;
  status: StoreStatus;
  timezone: string;
  defaultRegionId: string | null;
  defaultSalesChannelId: string | null;
  defaultLocationId: string | null;
  supportedCurrencies: StoreCurrencyDTO[];
  supportedLocales: StoreLocaleDTO[];
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}
