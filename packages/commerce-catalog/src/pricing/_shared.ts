import {
  inChunks,
  priceRule,
  priceListRule,
  CommerceError,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, PriceRuleRow, PriceListRuleRow } from "@edgecart/commerce-core";
import type { PriceRuleOperator } from "@edgecart/contract";
import { and, eq, inArray, isNull, asc } from "drizzle-orm";

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

export async function loadPriceRules(
  db: CommerceDatabase,
  storeId: string,
  priceIds: string[]
): Promise<Map<string, PriceRuleRow[]>> {
  const result = new Map<string, PriceRuleRow[]>();
  if (priceIds.length === 0) {
    return result;
  }

  const rows = await inChunks(priceIds, (part) =>
    db
      .select()
      .from(priceRule)
      .where(
        and(
          eq(priceRule.storeId, storeId),
          inArray(priceRule.priceId, part),
          isNull(priceRule.deletedAt)
        )
      )
      .orderBy(asc(priceRule.priority))
  );

  for (const row of rows) {
    const list = result.get(row.priceId) ?? [];
    list.push(row);
    result.set(row.priceId, list);
  }

  return result;
}

export async function loadPriceListRules(
  db: CommerceDatabase,
  storeId: string,
  priceListIds: string[]
): Promise<Map<string, PriceListRuleRow[]>> {
  const result = new Map<string, PriceListRuleRow[]>();
  if (priceListIds.length === 0) {
    return result;
  }

  const rows = await inChunks(priceListIds, (part) =>
    db
      .select()
      .from(priceListRule)
      .where(
        and(
          eq(priceListRule.storeId, storeId),
          inArray(priceListRule.priceListId, part)
        )
      )
  );

  for (const row of rows) {
    const list = result.get(row.priceListId) ?? [];
    list.push(row);
    result.set(row.priceListId, list);
  }

  return result;
}

export interface ParsedRule {
  attribute: string;
  value: string;
  operator: PriceRuleOperator;
  priority: number;
}

export interface ParsedPriceListRule {
  attribute: string;
  value: string[];
}

export function parseOptionalInteger<
  T extends object,
  K extends keyof T & string,
>(body: T, field: K): number | undefined {
  const value = body[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be a non-negative integer`
    );
  }
  return value;
}
