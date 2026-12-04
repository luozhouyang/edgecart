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
  campaign_identifier?: string;
  starts_at?: string | null;
  ends_at?: string | null;
  budget?: CampaignBudgetRequest;
  metadata?: Metadata;
}

export interface ApplicationMethodRequest {
  type?: ApplicationMethodType;
  target_type?: ApplicationTargetType;
  value?: number;
  currency_code?: string;
  max_quantity?: number;
  buy_rules_min_quantity?: number;
  apply_to_quantity?: number;
  allocation?: ApplicationAllocation;
  target_selection_strategy?: string;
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
  is_automatic?: boolean;
  is_tax_inclusive?: boolean;
  limit?: number;
  type?: PromotionType;
  status?: PromotionStatus;
  campaign_id?: string;
  metadata?: Metadata;
  application_method?: ApplicationMethodRequest;
  rules?: PromotionRuleRequest[];
}

/** Raw promotion update payload; untrusted, so every field is optional. */
export interface UpdatePromotionRequest {
  code?: string;
  is_automatic?: boolean;
  is_tax_inclusive?: boolean;
  limit?: number | null;
  type?: PromotionType;
  status?: PromotionStatus;
  campaign_id?: string | null;
  metadata?: Metadata;
  application_method?: ApplicationMethodRequest;
}

/** Raw add-promotion-to-cart payload; untrusted, so the field is optional. */
export interface AddPromotionToCartRequest {
  code?: string;
}
