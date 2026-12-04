import type { AdminMerchantRuleSetsResource, CreateMerchantRuleSetRequest, MerchantRuleSetDTO, MerchantSimulationResponse, SimulateMerchantRulesRequest, MerchantRuleSetEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment } from "./_query";

export function createMerchantRuleSetsResource(
  request: AdminRequest
): AdminMerchantRuleSetsResource {
  return {
    async list() {
      return await request<{
        rule_sets: MerchantRuleSetDTO[];
        active: MerchantRuleSetDTO | null;
      }>("/merchant-rules");
    },

    async create(input: CreateMerchantRuleSetRequest) {
      const body = await request<
        MerchantRuleSetEntityResponse
      >("/merchant-rules", { method: "POST", body: input });
      return body.merchant_rule_set;
    },

    async simulate(input: SimulateMerchantRulesRequest) {
      return await request<MerchantSimulationResponse>("/merchant-rules/simulate", {
        method: "POST",
        body: input,
      });
    },

    async activate(id: string) {
      const body = await request<
        MerchantRuleSetEntityResponse
      >(`/merchant-rules/${segment(id)}/activate`, { method: "POST" });
      return body.merchant_rule_set;
    },

    async archive(id: string) {
      const body = await request<
        MerchantRuleSetEntityResponse
      >(`/merchant-rules/${segment(id)}`, { method: "DELETE" });
      return body.merchant_rule_set;
    },
  };
}
