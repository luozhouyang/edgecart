import type { Metadata } from "../common/metadata";
import type { PriceListStatus, PriceListType } from "./pricing-status";

export type PriceRuleOperator = "gte" | "lte" | "gt" | "lt" | "eq";

export interface PriceRuleDTO {
  id: string;
  attribute: string;
  value: string;
  operator: PriceRuleOperator;
  priority: number;
}

export interface PriceDTO {
  id: string;
  price_set_id: string;
  price_list_id: string | null;
  title: string | null;
  currency_code: string;
  /** Integer minor units (USD 20.50 -> 2050). */
  amount: number;
  min_quantity: number | null;
  max_quantity: number | null;
  rules_count: number;
  rules: PriceRuleDTO[];
  created_at: string;
  updated_at: string;
}

export interface PriceListRuleDTO {
  id: string;
  attribute: string;
  value: string[];
}

export interface PriceListDTO {
  id: string;
  title: string;
  description: string | null;
  status: PriceListStatus;
  type: PriceListType;
  starts_at: string | null;
  ends_at: string | null;
  rules_count: number;
  rules: PriceListRuleDTO[];
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}

export interface PriceSetDTO {
  id: string;
  prices: PriceDTO[];
}
