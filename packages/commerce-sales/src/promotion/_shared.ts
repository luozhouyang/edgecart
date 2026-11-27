import { inChunks, applicationMethod, promotionRule } from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  ApplicationMethodRow,
  PromotionRuleRow,
} from "@edgecart/commerce-core";
import { and, eq, inArray, asc } from "drizzle-orm";

export async function loadPromotionChildren(
  db: CommerceDatabase,
  storeId: string,
  promotionIds: string[]
): Promise<
  [
    Map<string, ApplicationMethodRow>,
    Map<string, PromotionRuleRow[]>,
  ]
> {
  const methods = new Map<string, ApplicationMethodRow>();
  const rules = new Map<string, PromotionRuleRow[]>();
  if (promotionIds.length === 0) {
    return [methods, rules];
  }

  const [methodRows, ruleRows] = await Promise.all([
    inChunks(promotionIds, (part) =>
      db
        .select()
        .from(applicationMethod)
        .where(
          and(
            eq(applicationMethod.storeId, storeId),
            inArray(applicationMethod.promotionId, part)
          )
        )
    ),
    inChunks(promotionIds, (part) =>
      db
        .select()
        .from(promotionRule)
        .where(
          and(
            eq(promotionRule.storeId, storeId),
            inArray(promotionRule.promotionId, part)
          )
        )
        .orderBy(asc(promotionRule.createdAt))
    ),
  ]);

  for (const method of methodRows) {
    methods.set(method.promotionId, method);
  }
  for (const rule of ruleRows) {
    const list = rules.get(rule.promotionId) ?? [];
    list.push(rule);
    rules.set(rule.promotionId, list);
  }

  return [methods, rules];
}
