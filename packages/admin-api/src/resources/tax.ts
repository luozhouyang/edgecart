import type { AdminTaxRateRulesResource, AdminTaxRatesResource, AdminTaxRegionsResource, CreateTaxRateRequest, CreateTaxRateRuleRequest, CreateTaxRegionRequest, DeletedResponse, TaxRateDTO, TaxRateRuleDTO, TaxRegionDTO, TaxRegionEntityResponse, TaxRateRuleEntityResponse, TaxRateEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

export function createTaxRegionsResource(
  request: AdminRequest
): AdminTaxRegionsResource {
  return {
    async list(query) {
      const body = await request<{ tax_regions: TaxRegionDTO[] }>(
        withQuery("/tax-regions", { country_code: query?.country_code })
      );
      return body.tax_regions;
    },

    async create(input: CreateTaxRegionRequest) {
      const body = await request<TaxRegionEntityResponse>(
        "/tax-regions",
        { method: "POST", body: input }
      );
      return body.tax_region;
    },

    async get(id: string) {
      const body = await request<TaxRegionEntityResponse>(
        `/tax-regions/${segment(id)}`
      );
      return body.tax_region;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/tax-regions/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}

export function createTaxRatesResource(
  request: AdminRequest
): AdminTaxRatesResource {
  return {
    async list(query) {
      const body = await request<{ tax_rates: TaxRateDTO[] }>(
        withQuery("/tax-rates", { tax_region_id: query?.tax_region_id })
      );
      return body.tax_rates;
    },

    async create(input: CreateTaxRateRequest) {
      const body = await request<TaxRateEntityResponse>(
        "/tax-rates",
        { method: "POST", body: input }
      );
      return body.tax_rate;
    },

    async get(id: string) {
      const body = await request<TaxRateEntityResponse>(
        `/tax-rates/${segment(id)}`
      );
      return body.tax_rate;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/tax-rates/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}

export function createTaxRateRulesResource(
  request: AdminRequest
): AdminTaxRateRulesResource {
  return {
    async list(query) {
      const body = await request<{ tax_rate_rules: TaxRateRuleDTO[] }>(
        withQuery("/tax-rate-rules", { tax_rate_id: query?.tax_rate_id })
      );
      return body.tax_rate_rules;
    },

    async create(input: CreateTaxRateRuleRequest) {
      const body = await request<
        TaxRateRuleEntityResponse
      >("/tax-rate-rules", { method: "POST", body: input });
      return body.tax_rate_rule;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/tax-rate-rules/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}
