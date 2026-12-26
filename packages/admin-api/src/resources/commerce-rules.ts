import type {
  AdminCommerceRuleSetsResource,
  CommerceRuleKind,
  CommerceRuleSetDTO,
  CommerceRuleSetEntityResponse,
  CommerceSimulationResponse,
  CreateCommerceRuleSetRequest,
  SimulateCommerceRulesRequest,
} from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment } from "./_query";

function rulesPath(kind: CommerceRuleKind): string {
  return kind === "discount" ? "/discount-rules" : "/checkout-rules";
}

export function createCommerceRuleSetsResource(
  request: AdminRequest
): AdminCommerceRuleSetsResource {
  return {
    async list(kind) {
      return await request<{
        ruleSets: CommerceRuleSetDTO[];
        active: CommerceRuleSetDTO | null;
      }>(rulesPath(kind));
    },

    async create(kind, input: CreateCommerceRuleSetRequest) {
      const body = await request<CommerceRuleSetEntityResponse>(
        rulesPath(kind),
        { method: "POST", body: input }
      );
      return body.commerceRuleSet;
    },

    async simulate(kind, input: SimulateCommerceRulesRequest) {
      return await request<CommerceSimulationResponse>(
        `${rulesPath(kind)}/simulate`,
        { method: "POST", body: input }
      );
    },

    async activate(kind, id) {
      const body = await request<CommerceRuleSetEntityResponse>(
        `${rulesPath(kind)}/${segment(id)}/activate`,
        { method: "POST" }
      );
      return body.commerceRuleSet;
    },

    async archive(kind, id) {
      const body = await request<CommerceRuleSetEntityResponse>(
        `${rulesPath(kind)}/${segment(id)}`,
        { method: "DELETE" }
      );
      return body.commerceRuleSet;
    },
  };
}
