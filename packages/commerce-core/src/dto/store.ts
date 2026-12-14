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
    logoUrl: row.logoUrl ?? null,
    status: row.status,
    timezone: row.timezone,
    defaultRegionId: row.defaultRegionId ?? null,
    defaultSalesChannelId: row.defaultSalesChannelId ?? null,
    defaultLocationId: row.defaultLocationId ?? null,
    supportedCurrencies: currencies.map((currency) => ({
      id: currency.id,
      currencyCode: currency.currencyCode,
      isDefault: currency.isDefault,
    })),
    supportedLocales: locales.map((locale) => ({
      id: locale.id,
      localeCode: locale.localeCode,
      isDefault: locale.isDefault,
    })),
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
