import type { Metadata } from "../common/metadata";

export interface TaxRateRuleDTO {
  id: string;
  tax_rate_id: string;
  reference: string;
  reference_id: string;
  metadata: Metadata;
}

export interface TaxRateDTO {
  id: string;
  tax_region_id: string;
  rate: number;
  code: string | null;
  name: string;
  is_default: boolean;
  is_combinable: boolean;
  metadata: Metadata;
  rules: TaxRateRuleDTO[];
  created_at: string;
  updated_at: string;
}

export interface TaxRegionDTO {
  id: string;
  country_code: string;
  province_code: string | null;
  provider_id: string;
  metadata: Metadata;
  tax_rates: TaxRateDTO[];
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
