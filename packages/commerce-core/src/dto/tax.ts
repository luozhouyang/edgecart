import type { InferSelectModel } from "drizzle-orm";
import type { taxRate, taxRateRule, taxRegion } from "../schemas/tax";
import type { Metadata } from "../common/metadata";

export type TaxRegionRow = InferSelectModel<typeof taxRegion>;
export type TaxRateRow = InferSelectModel<typeof taxRate>;
export type TaxRateRuleRow = InferSelectModel<typeof taxRateRule>;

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

export function toTaxRateRuleDTO(row: TaxRateRuleRow): TaxRateRuleDTO {
  return {
    id: row.id,
    tax_rate_id: row.taxRateId,
    reference: row.reference,
    reference_id: row.referenceId,
    metadata: row.metadata ?? {},
  };
}

export function toTaxRateDTO(
  row: TaxRateRow,
  rules: TaxRateRuleRow[] = []
): TaxRateDTO {
  return {
    id: row.id,
    tax_region_id: row.taxRegionId,
    rate: row.rate,
    code: row.code ?? null,
    name: row.name,
    is_default: row.isDefault,
    is_combinable: row.isCombinable,
    metadata: row.metadata ?? {},
    rules: rules.map(toTaxRateRuleDTO),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toTaxRegionDTO(
  row: TaxRegionRow,
  rates: { rate: TaxRateRow; rules: TaxRateRuleRow[] }[]
): TaxRegionDTO {
  return {
    id: row.id,
    country_code: row.countryCode,
    province_code: row.provinceCode ?? null,
    provider_id: row.providerId,
    metadata: row.metadata ?? {},
    tax_rates: rates.map((entry) => toTaxRateDTO(entry.rate, entry.rules)),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    deleted_at: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}
