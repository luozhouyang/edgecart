import type { InferSelectModel } from "drizzle-orm";
import type { RegionCountryDTO, RegionDTO } from "@edgecart/contract";
import type { region, regionCountry } from "../schemas/region";

export type RegionRow = InferSelectModel<typeof region>;
export type RegionCountryRow = InferSelectModel<typeof regionCountry>;

export function toRegionCountryDTO(row: RegionCountryRow): RegionCountryDTO {
  return {
    id: row.id,
    iso2: row.iso2,
    iso3: row.iso3,
    numCode: row.numCode,
    name: row.name,
    displayName: row.displayName,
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
    currencyCode: row.currencyCode,
    automaticTaxes: row.automaticTaxes,
    countries: countries.map(toRegionCountryDTO),
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
