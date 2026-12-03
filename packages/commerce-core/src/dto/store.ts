import type { InferSelectModel } from "drizzle-orm";
import type { StoreStatus } from "../schemas/store";
import type { store, storeCurrency, storeLocale } from "../schemas";
import type { Metadata } from "../common/metadata";

export type StoreRow = InferSelectModel<typeof store>;
export type StoreCurrencyRow = InferSelectModel<typeof storeCurrency>;
export type StoreLocaleRow = InferSelectModel<typeof storeLocale>;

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

export function toStoreDTO(
  row: StoreRow,
  currencies: StoreCurrencyRow[],
  locales: StoreLocaleRow[]
): StoreDTO {
  return {
    id: row.id,
    name: row.name,
    handle: row.handle,
    domain: row.domain ?? null,
    description: row.description ?? null,
    logo_url: row.logoUrl ?? null,
    status: row.status,
    timezone: row.timezone,
    default_region_id: row.defaultRegionId ?? null,
    default_sales_channel_id: row.defaultSalesChannelId ?? null,
    default_location_id: row.defaultLocationId ?? null,
    supported_currencies: currencies.map((currency) => ({
      id: currency.id,
      currency_code: currency.currencyCode,
      is_default: currency.isDefault,
    })),
    supported_locales: locales.map((locale) => ({
      id: locale.id,
      locale_code: locale.localeCode,
    })),
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
