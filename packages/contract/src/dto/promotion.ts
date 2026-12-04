import type { Metadata } from "../common/metadata";

export interface CampaignDTO {
  id: string;
  name: string;
  description: string | null;
  campaign_identifier: string | null;
  starts_at: string | null;
  ends_at: string | null;
  budget: {
    type: "spend" | "usage";
    limit: number | null;
    used: number;
  } | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface ApplicationMethodDTO {
  id: string;
  promotion_id: string;
  type: string;
  target_type: string;
  value: number;
  currency_code: string | null;
  max_quantity: number | null;
  buy_rules_min_quantity: number | null;
  apply_to_quantity: number | null;
  allocation: string;
  target_selection_strategy: string | null;
  metadata: Metadata;
}

export interface PromotionRuleDTO {
  id: string;
  promotion_id: string;
  attribute: string;
  operator: string;
  values: (string | number)[];
  metadata: Metadata;
}

export interface PromotionDTO {
  id: string;
  code: string | null;
  is_automatic: boolean;
  is_tax_inclusive: boolean;
  limit: number | null;
  used: number;
  type: string;
  status: string;
  campaign_id: string | null;
  metadata: Metadata;
  application_method: ApplicationMethodDTO | null;
  rules: PromotionRuleDTO[];
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
