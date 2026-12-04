import type { AdminTaxRateRulesResource, AdminTaxRatesResource, AdminTaxRegionsResource, CreateTaxRateRequest, CreateTaxRateRuleRequest, CreateTaxRegionRequest, DeletedResponse, TaxRateDTO, TaxRateRuleDTO, TaxRegionDTO, TaxRegionEntityResponse, TaxRateRuleEntityResponse, TaxRateEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

export function createTaxRegionsResource(
  request: AdminRequest
): AdminTaxRegionsResource {
  return {
    async list(query) {
      const body = await request<{ taxRegions: TaxRegionDTO[] }>(
        withQuery("/tax-regions", { countryCode: query?.countryCode })
      );
      return body.taxRegions;
    },

    async create(input: CreateTaxRegionRequest) {
      const body = await request<TaxRegionEntityResponse>(
        "/tax-regions",
        { method: "POST", body: input }
      );
      return body.taxRegion;
    },

    async get(id: string) {
      const body = await request<TaxRegionEntityResponse>(
        `/tax-regions/${segment(id)}`
      );
      return body.taxRegion;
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
      const body = await request<{ taxRates: TaxRateDTO[] }>(
        withQuery("/tax-rates", { taxRegionId: query?.taxRegionId })
      );
      return body.taxRates;
    },

    async create(input: CreateTaxRateRequest) {
      const body = await request<TaxRateEntityResponse>(
        "/tax-rates",
        { method: "POST", body: input }
      );
      return body.taxRate;
    },

    async get(id: string) {
      const body = await request<TaxRateEntityResponse>(
        `/tax-rates/${segment(id)}`
      );
      return body.taxRate;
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
      const body = await request<{ taxRateRules: TaxRateRuleDTO[] }>(
        withQuery("/tax-rate-rules", { taxRateId: query?.taxRateId })
      );
      return body.taxRateRules;
    },

    async create(input: CreateTaxRateRuleRequest) {
      const body = await request<
        TaxRateRuleEntityResponse
      >("/tax-rate-rules", { method: "POST", body: input });
      return body.taxRateRule;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/tax-rate-rules/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}
