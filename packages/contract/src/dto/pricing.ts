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
  priceSetId: string;
  priceListId: string | null;
  title: string | null;
  currencyCode: string;
  /** Integer minor units (USD 20.50 -> 2050). */
  amount: number;
  minQuantity: number | null;
  maxQuantity: number | null;
  rulesCount: number;
  rules: PriceRuleDTO[];
  createdAt: string;
  updatedAt: string;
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
  startsAt: string | null;
  endsAt: string | null;
  rulesCount: number;
  rules: PriceListRuleDTO[];
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface PriceSetDTO {
  id: string;
  prices: PriceDTO[];
}
