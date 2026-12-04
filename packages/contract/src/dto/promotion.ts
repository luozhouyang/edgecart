import type { Metadata } from "../common/metadata";

export interface CampaignDTO {
  id: string;
  name: string;
  description: string | null;
  campaignIdentifier: string | null;
  startsAt: string | null;
  endsAt: string | null;
  budget: {
    type: "spend" | "usage";
    limit: number | null;
    used: number;
  } | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface ApplicationMethodDTO {
  id: string;
  promotionId: string;
  type: string;
  targetType: string;
  value: number;
  currencyCode: string | null;
  maxQuantity: number | null;
  buyRulesMinQuantity: number | null;
  applyToQuantity: number | null;
  allocation: string;
  targetSelectionStrategy: string | null;
  metadata: Metadata;
}

export interface PromotionRuleDTO {
  id: string;
  promotionId: string;
  attribute: string;
  operator: string;
  values: (string | number)[];
  metadata: Metadata;
}

export interface PromotionDTO {
  id: string;
  code: string | null;
  isAutomatic: boolean;
  isTaxInclusive: boolean;
  limit: number | null;
  used: number;
  type: string;
  status: string;
  campaignId: string | null;
  metadata: Metadata;
  applicationMethod: ApplicationMethodDTO | null;
  rules: PromotionRuleDTO[];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}
