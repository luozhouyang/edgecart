import type { InferSelectModel } from "drizzle-orm";
import type {
  ApplicationMethodDTO,
  CampaignDTO,
  PromotionDTO,
  PromotionRuleDTO,
} from "@edgecart/contract";
import type {
  applicationMethod,
  campaign,
  promotion,
  promotionRule,
} from "../schemas/promotion";

export type CampaignRow = InferSelectModel<typeof campaign>;
export type PromotionRow = InferSelectModel<typeof promotion>;
export type ApplicationMethodRow = InferSelectModel<typeof applicationMethod>;
export type PromotionRuleRow = InferSelectModel<typeof promotionRule>;

export function toCampaignDTO(row: CampaignRow): CampaignDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    campaignIdentifier: row.campaignIdentifier ?? null,
    startsAt: toIso(row.startsAt),
    endsAt: toIso(row.endsAt),
    budget: row.budgetType
      ? {
          type: row.budgetType,
          limit: row.budgetLimit ?? null,
          used: row.budgetUsed,
        }
      : null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

export function toApplicationMethodDTO(
  row: ApplicationMethodRow
): ApplicationMethodDTO {
  return {
    id: row.id,
    promotionId: row.promotionId,
    type: row.type,
    targetType: row.targetType,
    value: row.value,
    currencyCode: row.currencyCode ?? null,
    maxQuantity: row.maxQuantity ?? null,
    buyRulesMinQuantity: row.buyRulesMinQuantity ?? null,
    applyToQuantity: row.applyToQuantity ?? null,
    allocation: row.allocation,
    targetSelectionStrategy: row.targetSelectionStrategy ?? null,
    metadata: row.metadata ?? {},
  };
}

export function toPromotionRuleDTO(
  row: PromotionRuleRow
): PromotionRuleDTO {
  return {
    id: row.id,
    promotionId: row.promotionId,
    attribute: row.attribute,
    operator: row.operator,
    values: row.values,
    metadata: row.metadata ?? {},
  };
}

export function toPromotionDTO(
  row: PromotionRow,
  method: ApplicationMethodRow | null,
  rules: PromotionRuleRow[]
): PromotionDTO {
  return {
    id: row.id,
    code: row.code ?? null,
    isAutomatic: row.isAutomatic,
    isTaxInclusive: row.isTaxInclusive,
    limit: row.limit ?? null,
    used: row.used,
    type: row.type,
    status: row.status,
    campaignId: row.campaignId ?? null,
    metadata: row.metadata ?? {},
    applicationMethod: method ? toApplicationMethodDTO(method) : null,
    rules: rules.map(toPromotionRuleDTO),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}
