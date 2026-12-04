import type { Metadata } from "../common/metadata";

export interface RegionCountryDTO {
  id: string;
  iso2: string;
  iso3: string;
  numCode: string;
  name: string;
  displayName: string;
  metadata: Metadata;
}

export interface RegionDTO {
  id: string;
  name: string;
  currencyCode: string;
  automaticTaxes: boolean;
  countries: RegionCountryDTO[];
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}
