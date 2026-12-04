import type { Metadata } from "../common/metadata";

export interface TaxRateRuleDTO {
  id: string;
  taxRateId: string;
  reference: string;
  referenceId: string;
  metadata: Metadata;
}

export interface TaxRateDTO {
  id: string;
  taxRegionId: string;
  rate: number;
  code: string | null;
  name: string;
  isDefault: boolean;
  isCombinable: boolean;
  metadata: Metadata;
  rules: TaxRateRuleDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface TaxRegionDTO {
  id: string;
  countryCode: string;
  provinceCode: string | null;
  providerId: string;
  metadata: Metadata;
  taxRates: TaxRateDTO[];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}
