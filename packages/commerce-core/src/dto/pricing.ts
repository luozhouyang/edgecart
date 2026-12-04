import type { InferSelectModel } from "drizzle-orm";
import type {
  PriceDTO,
  PriceListDTO,
  PriceListRuleDTO,
  PriceRuleDTO,
  PriceSetDTO,
} from "@edgecart/contract";
import type {
  price,
  priceList,
  priceListRule,
  priceRule,
  priceSet,
} from "../schemas/pricing";

export type PriceRow = InferSelectModel<typeof price>;
export type PriceRuleRow = InferSelectModel<typeof priceRule>;
export type PriceListRow = InferSelectModel<typeof priceList>;
export type PriceListRuleRow = InferSelectModel<typeof priceListRule>;
export type PriceSetRow = InferSelectModel<typeof priceSet>;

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
    priceSetId: row.priceSetId,
    priceListId: row.priceListId ?? null,
    title: row.title ?? null,
    currencyCode: row.currencyCode,
    amount: row.amount,
    minQuantity: row.minQuantity ?? null,
    maxQuantity: row.maxQuantity ?? null,
    rulesCount: row.rulesCount,
    rules: rules.map(toPriceRuleDTO),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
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
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    rulesCount: row.rulesCount,
    rules: rules.map(toPriceListRuleDTO),
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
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
