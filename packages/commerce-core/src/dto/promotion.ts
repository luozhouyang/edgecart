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
    campaign_identifier: row.campaignIdentifier ?? null,
    starts_at: toIso(row.startsAt),
    ends_at: toIso(row.endsAt),
    budget: row.budgetType
      ? {
          type: row.budgetType,
          limit: row.budgetLimit ?? null,
          used: row.budgetUsed,
        }
      : null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    deleted_at: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

export function toApplicationMethodDTO(
  row: ApplicationMethodRow
): ApplicationMethodDTO {
  return {
    id: row.id,
    promotion_id: row.promotionId,
    type: row.type,
    target_type: row.targetType,
    value: row.value,
    currency_code: row.currencyCode ?? null,
    max_quantity: row.maxQuantity ?? null,
    buy_rules_min_quantity: row.buyRulesMinQuantity ?? null,
    apply_to_quantity: row.applyToQuantity ?? null,
    allocation: row.allocation,
    target_selection_strategy: row.targetSelectionStrategy ?? null,
    metadata: row.metadata ?? {},
  };
}

export function toPromotionRuleDTO(
  row: PromotionRuleRow
): PromotionRuleDTO {
  return {
    id: row.id,
    promotion_id: row.promotionId,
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
    is_automatic: row.isAutomatic,
    is_tax_inclusive: row.isTaxInclusive,
    limit: row.limit ?? null,
    used: row.used,
    type: row.type,
    status: row.status,
    campaign_id: row.campaignId ?? null,
    metadata: row.metadata ?? {},
    application_method: method ? toApplicationMethodDTO(method) : null,
    rules: rules.map(toPromotionRuleDTO),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    deleted_at: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}
