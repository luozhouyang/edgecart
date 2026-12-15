import type { Metadata } from "../common/metadata";
import type {
  ApplicationAllocation,
  ApplicationMethodType,
  ApplicationTargetType,
  PromotionRuleOperator,
  PromotionStatus,
  PromotionType,
} from "./promotion-status";

export interface CampaignBudgetRequest {
  type?: "spend" | "usage";
  limit?: number;
}

/** Raw campaign create payload; untrusted, so every field is optional. */
export interface CreateCampaignRequest {
  name?: string;
  description?: string;
  campaignIdentifier?: string;
  startsAt?: string | null;
  endsAt?: string | null;
  budget?: CampaignBudgetRequest;
  metadata?: Metadata;
}

/** Raw campaign update payload; untrusted, so every field is optional. */
export interface UpdateCampaignRequest {
  name?: string;
  description?: string | null;
  campaignIdentifier?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  budgetType?: "spend" | "usage" | null;
  budgetLimit?: number | null;
  budgetUsed?: number;
  metadata?: Metadata;
  updatedAt?: string;
}

export interface ApplicationMethodRequest {
  type?: ApplicationMethodType;
  targetType?: ApplicationTargetType;
  value?: number;
  currencyCode?: string;
  maxQuantity?: number;
  buyRulesMinQuantity?: number;
  applyToQuantity?: number;
  allocation?: ApplicationAllocation;
  targetSelectionStrategy?: string;
  metadata?: Metadata;
}

/** Raw promotion rule payload; untrusted, so every field is optional. */
export interface PromotionRuleRequest {
  attribute?: string;
  operator?: PromotionRuleOperator;
  values?: (string | number)[];
  metadata?: Metadata;
}

/** Raw promotion create payload; untrusted, so every field is optional. */
export interface CreatePromotionRequest {
  code?: string;
  isAutomatic?: boolean;
  isTaxInclusive?: boolean;
  limit?: number;
  type?: PromotionType;
  status?: PromotionStatus;
  campaignId?: string;
  metadata?: Metadata;
  applicationMethod?: ApplicationMethodRequest;
  rules?: PromotionRuleRequest[];
}

/** Raw promotion update payload; untrusted, so every field is optional. */
export interface UpdatePromotionRequest {
  code?: string | null;
  isAutomatic?: boolean;
  isTaxInclusive?: boolean;
  limit?: number | null;
  type?: PromotionType;
  status?: PromotionStatus;
  campaignId?: string | null;
  metadata?: Metadata;
  applicationMethod?: ApplicationMethodRequest;
  updatedAt?: string;
}

/** Raw add-promotion-to-cart payload; untrusted, so the field is optional. */
export interface AddPromotionToCartRequest {
  code?: string;
}
