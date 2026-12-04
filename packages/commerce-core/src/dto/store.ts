import type { InferSelectModel } from "drizzle-orm";
import type { StoreDTO } from "@edgecart/contract";
import type { store, storeCurrency, storeLocale } from "../schemas";

export type StoreRow = InferSelectModel<typeof store>;
export type StoreCurrencyRow = InferSelectModel<typeof storeCurrency>;
export type StoreLocaleRow = InferSelectModel<typeof storeLocale>;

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
