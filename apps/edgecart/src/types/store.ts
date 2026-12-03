import type { Metadata } from "@edgecart/commerce";
export type StoreStatus = "active" | "inactive" | "suspended";
export type StoreRole = "owner" | "admin" | "member" | "viewer";

export interface StoreCurrency {
  id: string;
  currency_code: string;
  is_default: boolean;
}

export interface StoreLocale {
  id: string;
  locale_code: string;
}

export interface Store {
  id: string;
  name: string;
  handle: string;
  domain: string | null;
  description: string | null;
  logo_url: string | null;
  status: StoreStatus;
  timezone: string;
  default_region_id: string | null;
  default_sales_channel_id: string | null;
  default_location_id: string | null;
  supported_currencies: StoreCurrency[];
  supported_locales: StoreLocale[];
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}

export interface CreateStoreRequest {
  name: string;
  handle?: string;
  description?: string;
  domain?: string;
  logo_url?: string;
  status?: StoreStatus;
  timezone?: string;
  currency_code?: string;
  locale_code?: string;
  metadata?: Metadata;
}

export interface UpdateStoreRequest {
  name?: string;
  handle?: string;
  description?: string;
  domain?: string;
  logo_url?: string;
  status?: StoreStatus;
  timezone?: string;
  default_region_id?: string;
  default_sales_channel_id?: string;
  default_location_id?: string;
  metadata?: Metadata;
}

export interface StoreListResponse {
  stores: Store[];
  count: number;
  offset: number;
  limit: number;
}

/** Response from `POST /api/stores/bootstrap`. */
export interface AdminBootstrapResponse {
  store: Store;
  role: StoreRole;
  created: boolean;
}

/** @deprecated use StoreListResponse */
export type StoreApiResponse = StoreListResponse;

export interface StoreState {
  currentStore: Store | null;
  stores: Store[];
  isLoading: boolean;
  error: string | null;
}
