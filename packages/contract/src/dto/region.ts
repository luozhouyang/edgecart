import type { Metadata } from "../common/metadata";

export interface RegionCountryDTO {
  id: string;
  iso_2: string;
  iso_3: string;
  num_code: string;
  name: string;
  display_name: string;
  metadata: Metadata;
}

export interface RegionDTO {
  id: string;
  name: string;
  currency_code: string;
  automatic_taxes: boolean;
  countries: RegionCountryDTO[];
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}
