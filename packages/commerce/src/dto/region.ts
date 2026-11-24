import type { InferSelectModel } from "drizzle-orm";
import type { region, regionCountry } from "../schema/region";

export type RegionRow = InferSelectModel<typeof region>;
export type RegionCountryRow = InferSelectModel<typeof regionCountry>;

export interface RegionCountryDTO {
  id: string;
  iso_2: string;
  iso_3: string;
  num_code: string;
  name: string;
  display_name: string;
  metadata: Record<string, unknown>;
}

export interface RegionDTO {
  id: string;
  name: string;
  currency_code: string;
  automatic_taxes: boolean;
  countries: RegionCountryDTO[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export function toRegionCountryDTO(row: RegionCountryRow): RegionCountryDTO {
  return {
    id: row.id,
    iso_2: row.iso2,
    iso_3: row.iso3,
    num_code: row.numCode,
    name: row.name,
    display_name: row.displayName,
    metadata: row.metadata ?? {},
  };
}

export function toRegionDTO(
  row: RegionRow,
  countries: RegionCountryRow[]
): RegionDTO {
  return {
    id: row.id,
    name: row.name,
    currency_code: row.currencyCode,
    automatic_taxes: row.automaticTaxes,
    countries: countries.map(toRegionCountryDTO),
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
