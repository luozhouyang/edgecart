import type { DeletedResponse } from "../common/pagination";
import type { TaxRateDTO, TaxRateRuleDTO, TaxRegionDTO } from "../dto/tax";
import type {
  CreateTaxRateRequest,
  CreateTaxRateRuleRequest,
  CreateTaxRegionRequest,
} from "../dto/sales-requests";

export interface AdminTaxRegionsResource {
  list(query?: { countryCode?: string }): Promise<TaxRegionDTO[]>;
  create(input: CreateTaxRegionRequest): Promise<TaxRegionDTO>;
  get(id: string): Promise<TaxRegionDTO>;
  delete(id: string): Promise<DeletedResponse>;
}

export interface AdminTaxRatesResource {
  list(query?: { taxRegionId?: string }): Promise<TaxRateDTO[]>;
  create(input: CreateTaxRateRequest): Promise<TaxRateDTO>;
  get(id: string): Promise<TaxRateDTO>;
  delete(id: string): Promise<DeletedResponse>;
}

export interface AdminTaxRateRulesResource {
  list(query?: { taxRateId?: string }): Promise<TaxRateRuleDTO[]>;
  create(input: CreateTaxRateRuleRequest): Promise<TaxRateRuleDTO>;
  delete(id: string): Promise<DeletedResponse>;
}
