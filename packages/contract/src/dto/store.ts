import type { Metadata } from "../common/metadata";

export type StoreStatus = "active" | "inactive" | "suspended";

export type StoreRole = "owner" | "admin" | "member" | "viewer";

export interface StoreBootstrapResponse {
  store: StoreDTO;
  role: StoreRole;
  created: boolean;
}

export interface StoreCurrencyDTO {
  id: string;
  currency_code: string;
  is_default: boolean;
}

export interface StoreLocaleDTO {
  id: string;
  locale_code: string;
}

export interface StoreDTO {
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
  supported_currencies: StoreCurrencyDTO[];
  supported_locales: StoreLocaleDTO[];
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}
