import type { AdminCampaignsResource, AdminPromotionsResource, CampaignDTO, CreateCampaignRequest, CreatePromotionRequest, DeletedResponse, PromotionDTO, PromotionRuleRequest, UpdateCampaignRequest, UpdatePromotionRequest, CampaignEntityResponse, PromotionRuleEntityResponse, PromotionEntityResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

export function createCampaignsResource(
  request: AdminRequest
): AdminCampaignsResource {
  return {
    async list() {
      const body = await request<{ campaigns: CampaignDTO[] }>("/campaigns");
      return body.campaigns;
    },

    async create(input: CreateCampaignRequest) {
      const body = await request<CampaignEntityResponse>(
        "/campaigns",
        { method: "POST", body: input }
      );
      return body.campaign;
    },

    async get(id: string) {
      const body = await request<CampaignEntityResponse>(
        `/campaigns/${segment(id)}`
      );
      return body.campaign;
    },

    async update(id: string, input: UpdateCampaignRequest) {
      const body = await request<CampaignEntityResponse>(
        `/campaigns/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.campaign;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/campaigns/${segment(id)}`, {
        method: "DELETE",
      });
    },
  };
}

export function createPromotionsResource(
  request: AdminRequest
): AdminPromotionsResource {
  return {
    async list(query) {
      const body = await request<{ promotions: PromotionDTO[] }>(
        withQuery("/promotions", {
          status: query?.status,
          campaignId: query?.campaignId,
        })
      );
      return body.promotions;
    },

    async create(input: CreatePromotionRequest) {
      const body = await request<PromotionEntityResponse>(
        "/promotions",
        { method: "POST", body: input }
      );
      return body.promotion;
    },

    async get(id: string) {
      const body = await request<PromotionEntityResponse>(
        `/promotions/${segment(id)}`
      );
      return body.promotion;
    },

    async update(id: string, input: UpdatePromotionRequest) {
      const body = await request<PromotionEntityResponse>(
        `/promotions/${segment(id)}`,
        { method: "POST", body: input }
      );
      return body.promotion;
    },

    async delete(id: string) {
      return await request<DeletedResponse>(`/promotions/${segment(id)}`, {
        method: "DELETE",
      });
    },

    async createRule(promotionId: string, input: PromotionRuleRequest) {
      const body = await request<
        PromotionRuleEntityResponse
      >(`/promotions/${segment(promotionId)}/rules`, {
        method: "POST",
        body: input,
      });
      return body.promotionRule;
    },

    async deleteRule(ruleId: string) {
      return await request<DeletedResponse>(
        `/promotion-rules/${segment(ruleId)}`,
        { method: "DELETE" }
      );
    },
  };
}
