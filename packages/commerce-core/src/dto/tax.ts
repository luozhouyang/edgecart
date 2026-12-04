import type { InferSelectModel } from "drizzle-orm";
import type {
  TaxRateDTO,
  TaxRateRuleDTO,
  TaxRegionDTO,
} from "@edgecart/contract";
import type { taxRate, taxRateRule, taxRegion } from "../schemas/tax";

export type TaxRegionRow = InferSelectModel<typeof taxRegion>;
export type TaxRateRow = InferSelectModel<typeof taxRate>;
export type TaxRateRuleRow = InferSelectModel<typeof taxRateRule>;

export function toTaxRateRuleDTO(row: TaxRateRuleRow): TaxRateRuleDTO {
  return {
    id: row.id,
    taxRateId: row.taxRateId,
    reference: row.reference,
    referenceId: row.referenceId,
    metadata: row.metadata ?? {},
  };
}

export function toTaxRateDTO(
  row: TaxRateRow,
  rules: TaxRateRuleRow[] = []
): TaxRateDTO {
  return {
    id: row.id,
    taxRegionId: row.taxRegionId,
    rate: row.rate,
    code: row.code ?? null,
    name: row.name,
    isDefault: row.isDefault,
    isCombinable: row.isCombinable,
    metadata: row.metadata ?? {},
    rules: rules.map(toTaxRateRuleDTO),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toTaxRegionDTO(
  row: TaxRegionRow,
  rates: { rate: TaxRateRow; rules: TaxRateRuleRow[] }[]
): TaxRegionDTO {
  return {
    id: row.id,
    countryCode: row.countryCode,
    provinceCode: row.provinceCode ?? null,
    providerId: row.providerId,
    metadata: row.metadata ?? {},
    taxRates: rates.map((entry) => toTaxRateDTO(entry.rate, entry.rules)),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}
