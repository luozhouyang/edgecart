import type { InferSelectModel } from "drizzle-orm";
import type { RegionCountryDTO, RegionDTO } from "@edgecart/contract";
import type { region, regionCountry } from "../schemas/region";

export type RegionRow = InferSelectModel<typeof region>;
export type RegionCountryRow = InferSelectModel<typeof regionCountry>;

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
