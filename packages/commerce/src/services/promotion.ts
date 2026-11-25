import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  or,
} from "drizzle-orm";
import { inChunks } from "../common/chunks";
import { CommerceError, isUniqueViolation } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import {
  expectObject,
  optionalBoolean,
  optionalEnum,
  optionalMetadata,
  optionalNumber,
  optionalString,
  requiredString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import type { CartAdjustmentDTO } from "../dto/cart";
import {
  toCampaignDTO,
  toPromotionDTO,
  toPromotionRuleDTO,
  type ApplicationMethodRow,
  type CampaignDTO,
  type PromotionDTO,
  type PromotionRuleDTO,
  type PromotionRuleRow,
  type PromotionRow,
} from "../dto/promotion";
import {
  APPLICATION_ALLOCATIONS,
  APPLICATION_METHOD_TYPES,
  APPLICATION_TARGET_TYPES,
  PROMOTION_RULE_OPERATORS,
  PROMOTION_STATUSES,
  PROMOTION_TYPES,
  applicationMethod,
  campaign,
  cartPromotion,
  promotion,
  promotionRule,
  type ApplicationAllocation,
  type ApplicationMethodType,
  type ApplicationTargetType,
  type PromotionRuleOperator,
  type PromotionStatus,
  type PromotionType,
} from "../schema/promotion";
import {
  cart,
  cartLineItem,
  cartShippingMethod,
} from "../schema/cart";

type CartRow = typeof cart.$inferSelect;
type CartLineRow = typeof cartLineItem.$inferSelect;
type CartMethodRow = typeof cartShippingMethod.$inferSelect;

export interface PromotionUsage {
  id: string;
  code: string | null;
  amount: number;
}

export interface CartPromotionCalculation {
  itemAdjustments: Map<string, CartAdjustmentDTO[]>;
  shippingAdjustments: Map<string, CartAdjustmentDTO[]>;
  promotions: PromotionUsage[];
}

// ---------------------------------------------------------------------------
// campaigns
// ---------------------------------------------------------------------------

export async function createCampaignForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<CampaignDTO> {
  const input = parseCampaignInput(body);
  const id = newId(ID_PREFIX.campaign);

  try {
    await db.insert(campaign).values({
      id,
      storeId,
      name: input.name,
      description: input.description ?? null,
      campaignIdentifier: input.campaignIdentifier ?? null,
      startsAt: input.startsAt ?? null,
      endsAt: input.endsAt ?? null,
      budgetType: input.budget?.type ?? null,
      budgetLimit: input.budget?.limit ?? null,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "Campaign identifier already exists"
      );
    }
    throw error;
  }

  return await getCampaignForStore(db, storeId, id);
}

export async function listCampaignsForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<CampaignDTO[]> {
  const rows = await db
    .select()
    .from(campaign)
    .where(and(eq(campaign.storeId, storeId), isNull(campaign.deletedAt)))
    .orderBy(asc(campaign.createdAt));

  return rows.map(toCampaignDTO);
}

export async function getCampaignForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<CampaignDTO> {
  const [row] = await db
    .select()
    .from(campaign)
    .where(
      and(
        eq(campaign.id, id),
        eq(campaign.storeId, storeId),
        isNull(campaign.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Campaign not found");
  }

  return toCampaignDTO(row);
}

export async function deleteCampaignForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<void> {
  await getCampaignForStore(db, storeId, id);
  await db
    .update(campaign)
    .set({ deletedAt: new Date() })
    .where(and(eq(campaign.id, id), eq(campaign.storeId, storeId)));
}

// ---------------------------------------------------------------------------
// promotions
// ---------------------------------------------------------------------------

export async function createPromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<PromotionDTO> {
  const input = parsePromotionInput(body);
  if (input.type === "buyget") {
    validateBuyGetApplicationMethod(input.applicationMethod);
  }

  if (!input.isAutomatic && !input.code) {
    throw new CommerceError(
      "invalid_data",
      "code is required unless the promotion is automatic"
    );
  }
  if (input.campaignId) {
    await getCampaignForStore(db, storeId, input.campaignId);
  }

  const id = newId(ID_PREFIX.promotion);
  const methodId = newId(ID_PREFIX.applicationMethod);
  const statements: unknown[] = [
    db.insert(promotion).values({
      id,
      storeId,
      code: input.code ?? null,
      isAutomatic: input.isAutomatic,
      isTaxInclusive: input.isTaxInclusive,
      limit: input.limit ?? null,
      type: input.type,
      status: input.status,
      campaignId: input.campaignId ?? null,
      metadata: input.metadata ?? null,
    }),
    db.insert(applicationMethod).values({
      id: methodId,
      storeId,
      promotionId: id,
      type: input.applicationMethod.type,
      targetType: input.applicationMethod.targetType,
      value: input.applicationMethod.value,
      currencyCode: input.applicationMethod.currencyCode ?? null,
      maxQuantity: input.applicationMethod.maxQuantity ?? null,
      buyRulesMinQuantity:
        input.applicationMethod.buyRulesMinQuantity ?? null,
      applyToQuantity: input.applicationMethod.applyToQuantity ?? null,
      allocation: input.applicationMethod.allocation,
      targetSelectionStrategy:
        input.applicationMethod.targetSelectionStrategy ?? null,
      metadata: input.applicationMethod.metadata ?? null,
    }),
  ];

  for (const rule of input.rules) {
    statements.push(
      db.insert(promotionRule).values({
        id: newId(ID_PREFIX.promotionRule),
        storeId,
        promotionId: id,
        attribute: rule.attribute,
        operator: rule.operator,
        values: rule.values,
        metadata: rule.metadata ?? null,
      })
    );
  }

  try {
    await db.batch(statements as never);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "Promotion code already exists"
      );
    }
    throw error;
  }

  return await getPromotionForStore(db, storeId, id);
}

export async function listPromotionsForStore(
  db: CommerceDatabase,
  storeId: string,
  filters: { status?: string; campaignId?: string } = {}
): Promise<PromotionDTO[]> {
  const conditions = [
    eq(promotion.storeId, storeId),
    isNull(promotion.deletedAt),
  ];
  if (filters.status) {
    conditions.push(eq(promotion.status, filters.status as PromotionStatus));
  }
  if (filters.campaignId) {
    conditions.push(eq(promotion.campaignId, filters.campaignId));
  }

  const rows = await db
    .select()
    .from(promotion)
    .where(and(...conditions))
    .orderBy(asc(promotion.createdAt));

  const [methods, rules] = await loadPromotionChildren(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  return rows.map((row) =>
    toPromotionDTO(
      row,
      methods.get(row.id) ?? null,
      rules.get(row.id) ?? []
    )
  );
}

export async function getPromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<PromotionDTO> {
  const [row] = await db
    .select()
    .from(promotion)
    .where(
      and(
        eq(promotion.id, id),
        eq(promotion.storeId, storeId),
        isNull(promotion.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Promotion not found");
  }

  const [methods, rules] = await loadPromotionChildren(db, storeId, [id]);
  return toPromotionDTO(
    row,
    methods.get(id) ?? null,
    rules.get(id) ?? []
  );
}

export async function getPromotionByCodeForStore(
  db: CommerceDatabase,
  storeId: string,
  code: string
): Promise<PromotionDTO | null> {
  const normalized = code.trim().toUpperCase();
  const [row] = await db
    .select()
    .from(promotion)
    .where(
      and(
        eq(promotion.storeId, storeId),
        eq(promotion.code, normalized),
        isNull(promotion.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    return null;
  }

  const [methods, rules] = await loadPromotionChildren(db, storeId, [row.id]);
  return toPromotionDTO(
    row,
    methods.get(row.id) ?? null,
    rules.get(row.id) ?? []
  );
}

export async function updatePromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  body: unknown
): Promise<PromotionDTO> {
  const existing = await getPromotionForStore(db, storeId, id);
  const input = parsePromotionUpdateInput(body);

  // The update may switch the promotion type without resending the method (or
  // resend the method for an existing buyget promotion), so validate the
  // effective type/method pair rather than only the provided fields.
  const effectiveType = input.type ?? existing.type;
  if (effectiveType === "buyget") {
    const effectiveMethod =
      input.applicationMethod ??
      (existing.application_method
        ? {
            type: existing.application_method.type,
            targetType: existing.application_method.target_type,
            value: existing.application_method.value,
            buyRulesMinQuantity:
              existing.application_method.buy_rules_min_quantity,
            applyToQuantity: existing.application_method.apply_to_quantity,
            maxQuantity: existing.application_method.max_quantity,
            targetSelectionStrategy:
              existing.application_method.target_selection_strategy,
          }
        : null);
    if (!effectiveMethod) {
      throw new CommerceError(
        "invalid_data",
        "buyget promotions require an application method"
      );
    }
    validateBuyGetApplicationMethod(effectiveMethod);
  }

  if (input.campaignId) {
    await getCampaignForStore(db, storeId, input.campaignId);
  }

  const statements: unknown[] = [
    db
      .update(promotion)
      .set({
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.isAutomatic !== undefined
          ? { isAutomatic: input.isAutomatic }
          : {}),
        ...(input.isTaxInclusive !== undefined
          ? { isTaxInclusive: input.isTaxInclusive }
          : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.campaignId !== undefined
          ? { campaignId: input.campaignId }
          : {}),
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      })
      .where(
        and(eq(promotion.id, id), eq(promotion.storeId, storeId))
      ),
  ];

  if (input.applicationMethod) {
    const method =
      existing.application_method &&
      (
        await db
          .select()
          .from(applicationMethod)
          .where(
            and(
              eq(applicationMethod.promotionId, id),
              eq(applicationMethod.storeId, storeId)
            )
          )
          .limit(1)
      )[0];

    if (method) {
      statements.push(
        db
          .update(applicationMethod)
          .set({
            type: input.applicationMethod.type,
            targetType: input.applicationMethod.targetType,
            value: input.applicationMethod.value,
            currencyCode: input.applicationMethod.currencyCode ?? null,
            maxQuantity: input.applicationMethod.maxQuantity ?? null,
            buyRulesMinQuantity:
              input.applicationMethod.buyRulesMinQuantity ?? null,
            applyToQuantity: input.applicationMethod.applyToQuantity ?? null,
            allocation: input.applicationMethod.allocation,
            targetSelectionStrategy:
              input.applicationMethod.targetSelectionStrategy ?? null,
            metadata: input.applicationMethod.metadata ?? null,
          })
          .where(eq(applicationMethod.id, method.id))
      );
    }
  }

  try {
    await db.batch(statements as never);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "Promotion code already exists"
      );
    }
    throw error;
  }

  return await getPromotionForStore(db, storeId, id);
}

export async function deletePromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<void> {
  await getPromotionForStore(db, storeId, id);
  await db
    .update(promotion)
    .set({ deletedAt: new Date() })
    .where(and(eq(promotion.id, id), eq(promotion.storeId, storeId)));
}

export async function createPromotionRuleForStore(
  db: CommerceDatabase,
  storeId: string,
  promotionId: string,
  body: unknown
): Promise<PromotionRuleDTO> {
  await getPromotionForStore(db, storeId, promotionId);
  const rule = parseRule(expectObject(body), "body");
  const id = newId(ID_PREFIX.promotionRule);

  await db.insert(promotionRule).values({
    id,
    storeId,
    promotionId,
    attribute: rule.attribute,
    operator: rule.operator,
    values: rule.values,
    metadata: rule.metadata ?? null,
  });

  const [row] = await db
    .select()
    .from(promotionRule)
    .where(eq(promotionRule.id, id))
    .limit(1);

  return toPromotionRuleDTO(row!);
}

export async function deletePromotionRuleForStore(
  db: CommerceDatabase,
  storeId: string,
  ruleId: string
): Promise<void> {
  const [row] = await db
    .select({ id: promotionRule.id })
    .from(promotionRule)
    .where(
      and(
        eq(promotionRule.id, ruleId),
        eq(promotionRule.storeId, storeId)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Promotion rule not found");
  }

  await db
    .delete(promotionRule)
    .where(
      and(
        eq(promotionRule.id, ruleId),
        eq(promotionRule.storeId, storeId)
      )
    );
}

// ---------------------------------------------------------------------------
// cart application
// ---------------------------------------------------------------------------

export async function addPromotionToCartForStore(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  body: unknown
): Promise<void> {
  const cartRow = await getCartRow(db, storeId, cartId);
  if (cartRow.completedAt) {
    throw new CommerceError("conflict", "Cart is already completed");
  }

  const input = expectObject(body);
  const code = requiredString(input, "code", { maxLength: 64 });
  const promotionRow = await getPromotionByCodeForStore(db, storeId, code);

  if (!promotionRow) {
    throw new CommerceError("not_found", "Promotion not found");
  }
  if (promotionRow.status !== "active") {
    throw new CommerceError("not_allowed", "Promotion is not active");
  }
  if (
    promotionRow.limit !== null &&
    promotionRow.used >= promotionRow.limit
  ) {
    throw new CommerceError("conflict", "Promotion usage limit reached");
  }

  try {
    await db.insert(cartPromotion).values({
      id: newId(ID_PREFIX.cartPromotion),
      storeId,
      cartId,
      promotionId: promotionRow.id,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return;
    }
    throw error;
  }
}

export async function removePromotionFromCartForStore(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  promotionId: string
): Promise<void> {
  await getCartRow(db, storeId, cartId);
  await db
    .delete(cartPromotion)
    .where(
      and(
        eq(cartPromotion.storeId, storeId),
        eq(cartPromotion.cartId, cartId),
        eq(cartPromotion.promotionId, promotionId)
      )
    );
}

export async function calculateCartPromotionsForStore(
  db: CommerceDatabase,
  storeId: string,
  cart: CartRow,
  items: CartLineRow[],
  shippingMethods: CartMethodRow[],
  now: Date = new Date()
): Promise<CartPromotionCalculation> {
  const result: CartPromotionCalculation = {
    itemAdjustments: new Map(),
    shippingAdjustments: new Map(),
    promotions: [],
  };

  const links = await db
    .select()
    .from(cartPromotion)
    .where(
      and(
        eq(cartPromotion.storeId, storeId),
        eq(cartPromotion.cartId, cart.id)
      )
    )
    .orderBy(asc(cartPromotion.createdAt));

  if (items.length === 0 && shippingMethods.length === 0) {
    return result;
  }

  const linkedIds = Array.from(
    new Set(links.map((link) => link.promotionId))
  );
  const promotions = await loadApplicablePromotions(db, storeId, linkedIds);

  if (promotions.length === 0) {
    return result;
  }

  const campaignIds = Array.from(
    new Set(
      promotions
        .map((row) => row.campaignId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const campaigns =
    campaignIds.length > 0
      ? await inChunks(campaignIds, (part) =>
          db
            .select()
            .from(campaign)
            .where(
              and(
                eq(campaign.storeId, storeId),
                inArray(campaign.id, part)
              )
            )
        )
      : [];
  const campaignById = new Map(campaigns.map((row) => [row.id, row]));

  const [methods, rules] = await loadPromotionChildren(
    db,
    storeId,
    promotions.map((row) => row.id)
  );

  const linkOrder = new Map(links.map((link, index) => [link.promotionId, index]));
  const ordered = [...promotions].sort((a, b) => {
    const aManual = linkOrder.has(a.id);
    const bManual = linkOrder.has(b.id);
    if (aManual !== bManual) {
      return aManual ? -1 : 1;
    }
    if (aManual) {
      return (linkOrder.get(a.id) ?? 0) - (linkOrder.get(b.id) ?? 0);
    }
    return a.createdAt.getTime() - b.createdAt.getTime();
  });

  const remainingItems = new Map(
    items.map((item) => [item.id, item.unitPrice * item.quantity])
  );
  const remainingShipping = new Map(
    shippingMethods.map((method) => [method.id, method.amount])
  );
  const itemSubtotal = items.reduce(
    (sum, item) => sum + item.unitPrice * item.quantity,
    0
  );
  const cartTotal =
    itemSubtotal +
    shippingMethods.reduce((sum, method) => sum + method.amount, 0);
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);

  for (const promotionRow of ordered) {
    const method = methods.get(promotionRow.id);
    if (!method) {
      continue;
    }

    if (
      promotionRow.limit !== null &&
      promotionRow.used >= promotionRow.limit
    ) {
      continue;
    }

    const campaignRow = promotionRow.campaignId
      ? campaignById.get(promotionRow.campaignId)
      : null;
    if (campaignRow) {
      if (campaignRow.deletedAt) {
        continue;
      }
      if (campaignRow.startsAt && campaignRow.startsAt > now) {
        continue;
      }
      if (campaignRow.endsAt && campaignRow.endsAt <= now) {
        continue;
      }
      if (
        campaignRow.budgetType &&
        campaignRow.budgetLimit !== null &&
        campaignRow.budgetUsed >= campaignRow.budgetLimit
      ) {
        continue;
      }
    }

    if (
      method.type === "fixed" &&
      method.currencyCode &&
      method.currencyCode !== cart.currencyCode
    ) {
      continue;
    }

    const promotionRules = rules.get(promotionRow.id) ?? [];
    const cartRules = promotionRules.filter(
      (rule) =>
        !rule.attribute.startsWith("item.") &&
        !rule.attribute.startsWith("shipping_option.")
    );
    if (
      !cartRules.every((rule) =>
        evaluateCartRule(rule, {
          cart,
          itemSubtotal,
          cartTotal,
          itemCount,
        })
      )
    ) {
      continue;
    }

    const itemRules = promotionRules.filter((rule) =>
      rule.attribute.startsWith("item.")
    );
    // Non-discountable lines can never receive an item-level discount, and
    // item rules are eligibility filters for every item-targeted campaign,
    // including order-target campaigns that allocate across line items.
    const qualifyingItems = items.filter(
      (item) =>
        item.isDiscountable &&
        itemRules.every((rule) => evaluateItemRule(rule, item))
    );

    const methodRules = promotionRules.filter((rule) =>
      rule.attribute.startsWith("shipping_option.")
    );
    const qualifyingMethods = shippingMethods.filter((shippingMethod) =>
      methodRules.every((rule) =>
        evaluateShippingRule(rule, shippingMethod)
      )
    );

    let promotionAmount = 0;

    const applyItemDiscounts = (
      discounts: { id: string; amount: number }[]
    ): number => {
      let amount = 0;
      for (const discount of discounts) {
        if (discount.amount <= 0) {
          continue;
        }
        const next = Math.max(
          0,
          (remainingItems.get(discount.id) ?? 0) - discount.amount
        );
        remainingItems.set(discount.id, next);
        const list = result.itemAdjustments.get(discount.id) ?? [];
        list.push(
          promotionAdjustment(
            promotionRow,
            discount.amount,
            discount.id,
            "item"
          )
        );
        result.itemAdjustments.set(discount.id, list);
        amount += discount.amount;
      }
      return amount;
    };

    if (promotionRow.type === "buyget") {
      // Buyget promotions only discount items. Rows created before buyget
      // validation existed may still be missing the required configuration;
      // skip them instead of failing the whole cart read.
      if (method.targetType !== "items") {
        continue;
      }
      const targetItems = qualifyingItems.filter(
        (item) => (remainingItems.get(item.id) ?? 0) > 0
      );
      if (targetItems.length === 0) {
        continue;
      }

      promotionAmount += applyItemDiscounts(
        computeBuyGetDiscounts(
          method,
          targetItems.map((item) => ({
            id: item.id,
            unitPrice: item.unitPrice,
            quantity: item.quantity,
            isDiscountable: item.isDiscountable,
            remaining: remainingItems.get(item.id) ?? 0,
          }))
        )
      );
    } else if (method.targetType === "shipping_methods") {
      if (qualifyingMethods.length === 0) {
        continue;
      }
      const discounts = computeDiscounts(
        method,
        qualifyingMethods.map((shippingMethod) => ({
          id: shippingMethod.id,
          base: remainingShipping.get(shippingMethod.id) ?? 0,
        }))
      );
      for (const discount of discounts) {
        if (discount.amount <= 0) {
          continue;
        }
        const next = Math.max(
          0,
          (remainingShipping.get(discount.id) ?? 0) - discount.amount
        );
        remainingShipping.set(discount.id, next);
        const list = result.shippingAdjustments.get(discount.id) ?? [];
        list.push(
          promotionAdjustment(
            promotionRow,
            discount.amount,
            discount.id,
            "shipping"
          )
        );
        result.shippingAdjustments.set(discount.id, list);
        promotionAmount += discount.amount;
      }
    } else {
      // "items" targets only qualifying lines; "order" targets allocate
      // across the same eligible lines (never non-discountable items).
      const targetItems = qualifyingItems;
      if (targetItems.length === 0) {
        continue;
      }

      const discounts = computeDiscounts(
        method,
        targetItems.map((item) => ({
          id: item.id,
          base: Math.min(
            remainingItems.get(item.id) ?? 0,
            item.unitPrice *
              (method.maxQuantity
                ? Math.min(item.quantity, method.maxQuantity)
                : item.quantity)
          ),
        }))
      );

      promotionAmount += applyItemDiscounts(discounts);
    }

    if (promotionAmount > 0) {
      result.promotions.push({
        id: promotionRow.id,
        code: promotionRow.code ?? null,
        amount: promotionAmount,
      });
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// calculation helpers
// ---------------------------------------------------------------------------

/**
 * Medusa v2 `target_selection_strategy` values for buyget promotions. The
 * Medusa default is `most_expensive_first`; `cheapest_first` opts into
 * discounting the cheapest eligible units instead.
 */
export const TARGET_SELECTION_STRATEGIES = [
  "most_expensive_first",
  "cheapest_first",
] as const;
export type TargetSelectionStrategy =
  (typeof TARGET_SELECTION_STRATEGIES)[number];

export interface BuyGetApplicationMethodInput {
  type: string;
  targetType: string;
  value: number;
  buyRulesMinQuantity?: number | null;
  applyToQuantity?: number | null;
  maxQuantity?: number | null;
  targetSelectionStrategy?: string | null;
}

/**
 * Validates the Medusa buyget contract at promotion creation/update time.
 *
 * A buyget promotion discounts `apply_to_quantity` units for every complete
 * group of `buy_rules_min_quantity` qualifying units. It can only target
 * items, and `max_quantity` (when present) caps the total discounted units,
 * so it must fit at least one full group.
 */
export function validateBuyGetApplicationMethod(
  method: BuyGetApplicationMethodInput
): void {
  if (method.targetType !== "items") {
    throw new CommerceError(
      "invalid_data",
      "buyget promotions must have target_type items"
    );
  }
  if (
    method.buyRulesMinQuantity === undefined ||
    method.buyRulesMinQuantity === null ||
    !Number.isInteger(method.buyRulesMinQuantity) ||
    method.buyRulesMinQuantity <= 0
  ) {
    throw new CommerceError(
      "invalid_data",
      "buyget promotions require a positive integer buy_rules_min_quantity"
    );
  }
  if (
    method.applyToQuantity === undefined ||
    method.applyToQuantity === null ||
    !Number.isInteger(method.applyToQuantity) ||
    method.applyToQuantity <= 0
  ) {
    throw new CommerceError(
      "invalid_data",
      "buyget promotions require a positive integer apply_to_quantity"
    );
  }
  if (method.type !== "percentage" && method.type !== "fixed") {
    throw new CommerceError(
      "invalid_data",
      "application_method type must be percentage or fixed"
    );
  }
  if (
    method.type === "percentage" &&
    (!Number.isFinite(method.value) ||
      method.value < 0 ||
      method.value > 100)
  ) {
    throw new CommerceError(
      "invalid_data",
      "percentage value must be between 0 and 100"
    );
  }
  if (
    method.type === "fixed" &&
    (!Number.isInteger(method.value) || method.value <= 0)
  ) {
    throw new CommerceError(
      "invalid_data",
      "fixed value must be a positive integer in minor units"
    );
  }
  if (
    method.targetSelectionStrategy !== undefined &&
    method.targetSelectionStrategy !== null &&
    !TARGET_SELECTION_STRATEGIES.includes(
      method.targetSelectionStrategy as TargetSelectionStrategy
    )
  ) {
    throw new CommerceError(
      "invalid_data",
      `target_selection_strategy must be one of: ${TARGET_SELECTION_STRATEGIES.join(", ")}`
    );
  }
  if (method.maxQuantity !== undefined && method.maxQuantity !== null) {
    if (!Number.isInteger(method.maxQuantity) || method.maxQuantity <= 0) {
      throw new CommerceError(
        "invalid_data",
        "max_quantity must be a positive integer"
      );
    }
    if (method.maxQuantity < method.applyToQuantity) {
      throw new CommerceError(
        "invalid_data",
        "max_quantity must be greater than or equal to apply_to_quantity"
      );
    }
  }
}

export interface BuyGetLineInput {
  id: string;
  unitPrice: number;
  quantity: number;
  /** Discountable amount left on the line after previous promotions. */
  remaining: number;
  /** Defaults to true; non-discountable lines never receive a discount. */
  isDiscountable?: boolean;
}

export interface BuyGetDiscountMethod {
  type: string;
  value: number;
  buyRulesMinQuantity?: number | null;
  applyToQuantity?: number | null;
  maxQuantity?: number | null;
  targetSelectionStrategy?: string | null;
}

export interface BuyGetLineDiscount {
  id: string;
  amount: number;
}

/**
 * Computes Medusa-aligned buyget discounts without touching the database.
 *
 * - One complete group of `buy_rules_min_quantity` qualifying units grants
 *   `apply_to_quantity` discounted units:
 *   `groups = floor(totalQuantity / buy_rules_min_quantity)`.
 * - `max_quantity`, when set, caps the total discounted units.
 * - `target_selection_strategy` orders the unit pool by unit price
 *   (`most_expensive_first` by default, `cheapest_first` when requested);
 *   line id and unit index break ties so the result is deterministic.
 * - Each discounted unit receives `round(unitPrice * value / 100)` for
 *   percentage promotions or `min(unitPrice, value)` for fixed ones, capped
 *   by the line's remaining discountable amount.
 *
 * Simplification versus Medusa: Medusa reserves the "buy X" units from the
 * highest-priced units first and discounts the leftover target units. This
 * implementation selects `groups * apply_to_quantity` discounted units
 * directly from the full qualifying pool, which matches the group model
 * documented for edgecart.
 */
export function computeBuyGetDiscounts(
  method: BuyGetDiscountMethod,
  lines: BuyGetLineInput[]
): BuyGetLineDiscount[] {
  if (method.type !== "percentage" && method.type !== "fixed") {
    return [];
  }

  const buyMin = method.buyRulesMinQuantity;
  const applyTo = method.applyToQuantity;
  if (
    buyMin === undefined ||
    buyMin === null ||
    !Number.isInteger(buyMin) ||
    buyMin <= 0 ||
    applyTo === undefined ||
    applyTo === null ||
    !Number.isInteger(applyTo) ||
    applyTo <= 0
  ) {
    return [];
  }

  const eligible = lines.filter(
    (line) =>
      line.isDiscountable !== false &&
      line.unitPrice > 0 &&
      line.quantity > 0 &&
      line.remaining > 0
  );
  if (eligible.length === 0) {
    return [];
  }

  const totalQuantity = eligible.reduce(
    (sum, line) => sum + line.quantity,
    0
  );
  const groups = Math.floor(totalQuantity / buyMin);
  if (groups === 0) {
    return [];
  }

  let discountedUnits = groups * applyTo;
  if (method.maxQuantity !== undefined && method.maxQuantity !== null) {
    discountedUnits = Math.min(discountedUnits, method.maxQuantity);
  }
  discountedUnits = Math.min(discountedUnits, totalQuantity);
  if (discountedUnits <= 0) {
    return [];
  }

  const units: { lineId: string; unitPrice: number; index: number }[] = [];
  for (const line of eligible) {
    for (let index = 0; index < line.quantity; index += 1) {
      units.push({ lineId: line.id, unitPrice: line.unitPrice, index });
    }
  }

  const direction =
    method.targetSelectionStrategy === "cheapest_first" ? 1 : -1;
  units.sort(
    (a, b) =>
      direction * (a.unitPrice - b.unitPrice) ||
      a.lineId.localeCompare(b.lineId) ||
      a.index - b.index
  );

  const remainingByLine = new Map(
    eligible.map((line) => [line.id, line.remaining])
  );
  const totals = new Map<string, number>();

  for (const unit of units.slice(0, discountedUnits)) {
    const available = remainingByLine.get(unit.lineId) ?? 0;
    if (available <= 0) {
      continue;
    }

    const unitDiscount =
      method.type === "percentage"
        ? Math.round((unit.unitPrice * method.value) / 100)
        : Math.min(unit.unitPrice, method.value);
    if (unitDiscount <= 0) {
      continue;
    }

    const amount = Math.min(unitDiscount, available);
    remainingByLine.set(unit.lineId, available - amount);
    totals.set(unit.lineId, (totals.get(unit.lineId) ?? 0) + amount);
  }

  return Array.from(totals, ([id, amount]) => ({ id, amount }));
}

export interface DiscountInput {
  id: string;
  base: number;
}

export interface StandardDiscountMethod {
  type: ApplicationMethodType;
  value: number;
  allocation: ApplicationAllocation;
}

export function computeDiscounts(
  method: StandardDiscountMethod,
  inputs: DiscountInput[]
): { id: string; amount: number }[] {
  const eligible = inputs.filter((input) => input.base > 0);
  if (eligible.length === 0) {
    return [];
  }

  if (method.type === "percentage") {
    return eligible.map((input) => ({
      id: input.id,
      amount: Math.min(
        input.base,
        Math.round((input.base * method.value) / 100)
      ),
    }));
  }

  const totalBase = eligible.reduce((sum, input) => sum + input.base, 0);
  const amount = Math.min(method.value, totalBase);

  if (method.allocation === "each") {
    return eligible.map((input) => ({
      id: input.id,
      amount: Math.min(input.base, method.value),
    }));
  }

  if (method.allocation === "once") {
    return [{ id: eligible[0].id, amount: Math.min(eligible[0].base, amount) }];
  }

  // "across": proportional split with deterministic remainder distribution.
  const raw = eligible.map((input) => ({
    id: input.id,
    exact: (amount * input.base) / totalBase,
  }));
  let allocated = 0;
  const discounts = raw.map((entry) => {
    const value = Math.floor(entry.exact);
    allocated += value;
    return { id: entry.id, amount: value, fraction: entry.exact - value };
  });

  let remainder = amount - allocated;
  const byFraction = [...discounts].sort(
    (a, b) => b.fraction - a.fraction || a.id.localeCompare(b.id)
  );
  for (const discount of byFraction) {
    if (remainder <= 0) {
      break;
    }
    discount.amount += 1;
    remainder -= 1;
  }

  return discounts.map(({ id, amount: value }) => ({ id, amount: value }));
}

function promotionAdjustment(
  promotionRow: PromotionRow,
  amount: number,
  lineId: string,
  target: "item" | "shipping"
): CartAdjustmentDTO {
  return {
    id: `cadja_${target}_${promotionRow.id}_${lineId}`,
    code: promotionRow.code ?? null,
    promotion_id: promotionRow.id,
    amount,
    is_tax_inclusive: promotionRow.isTaxInclusive,
    description: promotionRow.code
      ? `Promotion ${promotionRow.code}`
      : "Automatic promotion",
    provider_id: "promotion",
  };
}

function evaluateCartRule(
  rule: PromotionRuleRow,
  context: {
    cart: CartRow;
    itemSubtotal: number;
    cartTotal: number;
    itemCount: number;
  }
): boolean {
  let actual: string | number | null;
  switch (rule.attribute) {
    case "cart.subtotal":
      actual = context.itemSubtotal;
      break;
    case "cart.total":
      actual = context.cartTotal;
      break;
    case "cart.item_count":
      actual = context.itemCount;
      break;
    case "customer.id":
      actual = context.cart.customerId ?? null;
      break;
    case "currency_code":
      actual = context.cart.currencyCode;
      break;
    default:
      return false;
  }

  return compareRule(rule, actual);
}

function evaluateItemRule(
  rule: PromotionRuleRow,
  item: CartLineRow
): boolean {
  let actual: string | null;
  switch (rule.attribute) {
    case "item.product_id":
      actual = item.productId ?? null;
      break;
    case "item.product_type_id":
      actual = item.productTypeId ?? null;
      break;
    case "item.variant_id":
      actual = item.variantId ?? null;
      break;
    default:
      return false;
  }

  return compareRule(rule, actual);
}

function evaluateShippingRule(
  rule: PromotionRuleRow,
  method: CartMethodRow
): boolean {
  if (rule.attribute !== "shipping_option.id") {
    return false;
  }
  return compareRule(rule, method.shippingOptionId ?? null);
}

function compareRule(
  rule: PromotionRuleRow,
  actual: string | number | null
): boolean {
  const values = rule.values;

  switch (rule.operator) {
    case "eq":
      return values.some((value) => looseEquals(value, actual));
    case "ne":
      return values.every((value) => !looseEquals(value, actual));
    case "in":
      return values.some((value) => looseEquals(value, actual));
    case "nin":
      return values.every((value) => !looseEquals(value, actual));
    case "gt":
      return typeof actual === "number" && actual > Number(values[0]);
    case "gte":
      return typeof actual === "number" && actual >= Number(values[0]);
    case "lt":
      return typeof actual === "number" && actual < Number(values[0]);
    case "lte":
      return typeof actual === "number" && actual <= Number(values[0]);
    default:
      return false;
  }
}

function looseEquals(
  expected: string | number,
  actual: string | number | null
): boolean {
  if (actual === null) {
    return false;
  }
  return String(expected) === String(actual);
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

/**
 * Loads manually linked promotions plus every automatic promotion. The ID
 * list is chunked to stay inside D1's bound-parameter limit; the automatic
 * branch is repeated per chunk, so duplicates are collapsed by id.
 */
async function loadApplicablePromotions(
  db: CommerceDatabase,
  storeId: string,
  linkedIds: string[]
): Promise<PromotionRow[]> {
  const conditions = [
    eq(promotion.storeId, storeId),
    eq(promotion.status, "active"),
    isNull(promotion.deletedAt),
  ];

  if (linkedIds.length === 0) {
    return await db
      .select()
      .from(promotion)
      .where(and(...conditions, eq(promotion.isAutomatic, true)));
  }

  const rows = await inChunks(linkedIds, (part) =>
    db
      .select()
      .from(promotion)
      .where(
        and(
          ...conditions,
          or(inArray(promotion.id, part), eq(promotion.isAutomatic, true))
        )
      )
  );

  return Array.from(new Map(rows.map((row) => [row.id, row])).values());
}

async function loadPromotionChildren(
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

async function getCartRow(
  db: CommerceDatabase,
  storeId: string,
  cartId: string
) {
  const [row] = await db
    .select()
    .from(cart)
    .where(and(eq(cart.id, cartId), eq(cart.storeId, storeId)))
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Cart not found");
  }

  return row;
}

// ---------------------------------------------------------------------------
// input parsing
// ---------------------------------------------------------------------------

function parseCampaignInput(input: unknown): {
  name: string;
  description?: string;
  campaignIdentifier?: string;
  startsAt?: Date;
  endsAt?: Date;
  budget?: { type: "spend" | "usage"; limit: number };
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const description = optionalString(body, "description", { maxLength: 500 });
  const campaignIdentifier = optionalString(body, "campaign_identifier", {
    maxLength: 120,
  });
  const startsAt = parseDate(body.starts_at, "starts_at");
  const endsAt = parseDate(body.ends_at, "ends_at");
  const metadata = optionalMetadata(body);
  const budget = parseBudget(body.budget);

  if (startsAt && endsAt && endsAt <= startsAt) {
    throw new CommerceError("invalid_data", "ends_at must be after starts_at");
  }

  return {
    name: requiredString(body, "name", { maxLength: 120 }),
    ...(description !== undefined ? { description } : {}),
    ...(campaignIdentifier !== undefined ? { campaignIdentifier } : {}),
    ...(startsAt !== undefined ? { startsAt } : {}),
    ...(endsAt !== undefined ? { endsAt } : {}),
    ...(budget !== undefined ? { budget } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseBudget(input: unknown): {
  type: "spend" | "usage";
  limit: number;
} | undefined {
  if (input === undefined || input === null) {
    return undefined;
  }
  const body = expectObject(input, "budget");
  const type = optionalEnum(body, "type", ["spend", "usage"] as const);
  const limit = optionalNumber(body, "limit");
  if (!type || limit === undefined || !Number.isInteger(limit) || limit <= 0) {
    throw new CommerceError(
      "invalid_data",
      "budget requires type and a positive integer limit"
    );
  }
  return { type, limit };
}

function parsePromotionInput(input: unknown): {
  code?: string;
  isAutomatic: boolean;
  isTaxInclusive: boolean;
  limit?: number;
  type: PromotionType;
  status: PromotionStatus;
  campaignId?: string;
  metadata?: Record<string, unknown>;
  applicationMethod: {
    type: ApplicationMethodType;
    targetType: ApplicationTargetType;
    value: number;
    currencyCode?: string;
    maxQuantity?: number;
    buyRulesMinQuantity?: number;
    applyToQuantity?: number;
    allocation: ApplicationAllocation;
    targetSelectionStrategy?: string;
    metadata?: Record<string, unknown>;
  };
  rules: {
    attribute: string;
    operator: PromotionRuleOperator;
    values: (string | number)[];
    metadata?: Record<string, unknown>;
  }[];
} {
  const body = expectObject(input);
  const code = optionalString(body, "code", { maxLength: 64 });
  const isAutomatic = optionalBoolean(body, "is_automatic") ?? false;
  const isTaxInclusive = optionalBoolean(body, "is_tax_inclusive") ?? false;
  const limit = optionalNumber(body, "limit");
  if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
    throw new CommerceError("invalid_data", "limit must be a positive integer");
  }
  const type = optionalEnum(body, "type", PROMOTION_TYPES) ?? "standard";
  const status = optionalEnum(body, "status", PROMOTION_STATUSES) ?? "draft";
  const campaignId = optionalString(body, "campaign_id", { maxLength: 64 });
  const metadata = optionalMetadata(body);

  if (!body.application_method) {
    throw new CommerceError(
      "invalid_data",
      "application_method is required"
    );
  }
  const applicationMethodInput = parseApplicationMethod(
    expectObject(body.application_method, "application_method")
  );

  const rules: {
    attribute: string;
    operator: PromotionRuleOperator;
    values: (string | number)[];
    metadata?: Record<string, unknown>;
  }[] = [];
  if (body.rules !== undefined) {
    if (!Array.isArray(body.rules)) {
      throw new CommerceError("invalid_data", "rules must be an array");
    }
    for (const [index, raw] of body.rules.entries()) {
      rules.push(parseRule(expectObject(raw, `rules[${index}]`), `rules[${index}]`));
    }
  }

  return {
    ...(code !== undefined ? { code: code.toUpperCase() } : {}),
    isAutomatic,
    isTaxInclusive,
    ...(limit !== undefined ? { limit } : {}),
    type,
    status,
    ...(campaignId !== undefined ? { campaignId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    applicationMethod: applicationMethodInput,
    rules,
  };
}

function parsePromotionUpdateInput(input: unknown): {
  code?: string;
  isAutomatic?: boolean;
  isTaxInclusive?: boolean;
  limit?: number | null;
  type?: PromotionType;
  status?: PromotionStatus;
  campaignId?: string | null;
  metadata?: Record<string, unknown>;
  applicationMethod?: {
    type: ApplicationMethodType;
    targetType: ApplicationTargetType;
    value: number;
    currencyCode?: string;
    maxQuantity?: number;
    buyRulesMinQuantity?: number;
    applyToQuantity?: number;
    allocation: ApplicationAllocation;
    targetSelectionStrategy?: string;
    metadata?: Record<string, unknown>;
  };
} {
  const body = expectObject(input);
  const code = optionalString(body, "code", { maxLength: 64 });
  const isAutomatic = optionalBoolean(body, "is_automatic");
  const isTaxInclusive = optionalBoolean(body, "is_tax_inclusive");
  let limit: number | null | undefined;
  if (body.limit === null) {
    limit = null;
  } else if (body.limit !== undefined) {
    const value = optionalNumber(body, "limit");
    if (value === undefined || !Number.isInteger(value) || value <= 0) {
      throw new CommerceError(
        "invalid_data",
        "limit must be a positive integer"
      );
    }
    limit = value;
  }
  const type = optionalEnum(body, "type", PROMOTION_TYPES);
  const status = optionalEnum(body, "status", PROMOTION_STATUSES);
  let campaignId: string | null | undefined;
  if (body.campaign_id === null) {
    campaignId = null;
  } else if (body.campaign_id !== undefined) {
    campaignId = optionalString(body, "campaign_id", { maxLength: 64 });
  }
  const metadata = optionalMetadata(body);

  return {
    ...(code !== undefined ? { code: code.toUpperCase() } : {}),
    ...(isAutomatic !== undefined ? { isAutomatic } : {}),
    ...(isTaxInclusive !== undefined ? { isTaxInclusive } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(campaignId !== undefined ? { campaignId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(body.application_method !== undefined
      ? {
          applicationMethod: parseApplicationMethod(
            expectObject(body.application_method, "application_method")
          ),
        }
      : {}),
  };
}

function parseApplicationMethod(body: Record<string, unknown>): {
  type: ApplicationMethodType;
  targetType: ApplicationTargetType;
  value: number;
  currencyCode?: string;
  maxQuantity?: number;
  buyRulesMinQuantity?: number;
  applyToQuantity?: number;
  allocation: ApplicationAllocation;
  targetSelectionStrategy?: string;
  metadata?: Record<string, unknown>;
} {
  const type = optionalEnum(body, "type", APPLICATION_METHOD_TYPES);
  const targetType = optionalEnum(
    body,
    "target_type",
    APPLICATION_TARGET_TYPES
  );
  const value = optionalNumber(body, "value");

  if (!type || !targetType || value === undefined) {
    throw new CommerceError(
      "invalid_data",
      "application_method requires type, target_type and value"
    );
  }
  if (type === "percentage" && (value < 0 || value > 100)) {
    throw new CommerceError(
      "invalid_data",
      "percentage value must be between 0 and 100"
    );
  }
  if (type === "fixed" && (!Number.isInteger(value) || value <= 0)) {
    throw new CommerceError(
      "invalid_data",
      "fixed value must be a positive integer in minor units"
    );
  }

  const currencyCode = optionalString(body, "currency_code", {
    maxLength: 3,
  });
  if (type === "fixed" && !currencyCode) {
    throw new CommerceError(
      "invalid_data",
      "currency_code is required for fixed promotions"
    );
  }

  const maxQuantity = parseOptionalPositiveInt(body, "max_quantity");
  const buyRulesMinQuantity = parseOptionalPositiveInt(
    body,
    "buy_rules_min_quantity"
  );
  const applyToQuantity = parseOptionalPositiveInt(body, "apply_to_quantity");
  const allocation =
    optionalEnum(body, "allocation", APPLICATION_ALLOCATIONS) ?? "each";
  const targetSelectionStrategy = optionalString(
    body,
    "target_selection_strategy",
    { maxLength: 120 }
  );
  const metadata = optionalMetadata(body);

  return {
    type,
    targetType,
    value: type === "percentage" ? Math.round(value * 10000) / 10000 : value,
    ...(currencyCode !== undefined ? { currencyCode } : {}),
    ...(maxQuantity !== undefined ? { maxQuantity } : {}),
    ...(buyRulesMinQuantity !== undefined ? { buyRulesMinQuantity } : {}),
    ...(applyToQuantity !== undefined ? { applyToQuantity } : {}),
    allocation,
    ...(targetSelectionStrategy !== undefined
      ? { targetSelectionStrategy }
      : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseRule(
  body: Record<string, unknown>,
  field: string
): {
  attribute: string;
  operator: PromotionRuleOperator;
  values: (string | number)[];
  metadata?: Record<string, unknown>;
} {
  const attribute = requiredString(body, "attribute", { maxLength: 120 });
  const operator = optionalEnum(body, "operator", PROMOTION_RULE_OPERATORS);
  if (!operator) {
    throw new CommerceError(
      "invalid_data",
      `${field}.operator must be one of: ${PROMOTION_RULE_OPERATORS.join(", ")}`
    );
  }

  const values = body.values;
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    values.some(
      (value) =>
        typeof value !== "string" && typeof value !== "number"
    )
  ) {
    throw new CommerceError(
      "invalid_data",
      `${field}.values must be a non-empty array of strings or numbers`
    );
  }

  const metadata = optionalMetadata(body);

  return {
    attribute,
    operator,
    values: values as (string | number)[],
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseOptionalPositiveInt(
  body: Record<string, unknown>,
  field: string
): number | undefined {
  const value = optionalNumber(body, field);
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isInteger(value) || value <= 0) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be a positive integer`
    );
  }
  return value;
}

function parseDate(value: unknown, field: string): Date | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new CommerceError("invalid_data", `${field} must be an ISO date`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new CommerceError("invalid_data", `${field} must be an ISO date`);
  }
  return date;
}
