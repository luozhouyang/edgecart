import type { InferSelectModel } from "drizzle-orm";
import type {
  price,
  priceList,
  priceListRule,
  priceRule,
  priceSet,
} from "../schemas/pricing";
import type {
  PriceListStatus,
  PriceListType,
  PriceRuleOperator,
} from "../schemas/pricing";
import type { Metadata } from "../common/metadata";

export type PriceRow = InferSelectModel<typeof price>;
export type PriceRuleRow = InferSelectModel<typeof priceRule>;
export type PriceListRow = InferSelectModel<typeof priceList>;
export type PriceListRuleRow = InferSelectModel<typeof priceListRule>;
export type PriceSetRow = InferSelectModel<typeof priceSet>;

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

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export function toPriceRuleDTO(row: PriceRuleRow): PriceRuleDTO {
  return {
    id: row.id,
    attribute: row.attribute,
    value: row.value,
    operator: row.operator,
    priority: row.priority,
  };
}

export function toPriceDTO(
  row: PriceRow,
  rules: PriceRuleRow[] = []
): PriceDTO {
  return {
    id: row.id,
    price_set_id: row.priceSetId,
    price_list_id: row.priceListId ?? null,
    title: row.title ?? null,
    currency_code: row.currencyCode,
    amount: row.amount,
    min_quantity: row.minQuantity ?? null,
    max_quantity: row.maxQuantity ?? null,
    rules_count: row.rulesCount,
    rules: rules.map(toPriceRuleDTO),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toPriceListRuleDTO(
  row: PriceListRuleRow
): PriceListRuleDTO {
  let value: string[] = [];
  try {
    const parsed = JSON.parse(row.value);
    value = Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [String(parsed)];
  } catch {
    value = [row.value];
  }

  return {
    id: row.id,
    attribute: row.attribute,
    value,
  };
}

export function toPriceListDTO(
  row: PriceListRow,
  rules: PriceListRuleRow[] = []
): PriceListDTO {
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    status: row.status,
    type: row.type,
    starts_at: iso(row.startsAt),
    ends_at: iso(row.endsAt),
    rules_count: row.rulesCount,
    rules: rules.map(toPriceListRuleDTO),
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toPriceSetDTO(
  row: PriceSetRow,
  prices: PriceDTO[] = []
): PriceSetDTO {
  return {
    id: row.id,
    prices,
  };
}
