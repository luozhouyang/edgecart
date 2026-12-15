import {
  cart,
  cartLineItem,
  cartShippingMethod,
  cartPromotion,
  inChunks,
  campaign,
  promotion,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, PromotionRow, PromotionRuleRow } from "@edgecart/commerce-core";
import type { PromotionType, ApplicationMethodType, ApplicationAllocation, CartAdjustmentDTO } from "@edgecart/contract";
import { and, eq, asc, inArray, isNull, or } from "drizzle-orm";
import { loadPromotionChildren } from "./_shared";
import { computeBuyGetDiscounts } from "./buy-get";
import { customerMatchesSegmentForStore, getCustomerSegmentForStore } from "../customer-segment";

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

export interface CartPromotionOrderEntry {
  id: string;
  type: PromotionType;
  createdAt: Date;
}

/**
 * Orders cart promotions the way they are applied. Medusa applies buyget
 * promotions before standard ones so buyget unit reservations are not consumed
 * by earlier item discounts. Within each type group, manually linked
 * promotions keep link order and automatic promotions keep creation order.
 */
export function compareCartPromotions(
  a: CartPromotionOrderEntry,
  b: CartPromotionOrderEntry,
  linkOrder: Map<string, number>
): number {
  const aBuyGet = a.type === "buyget";
  const bBuyGet = b.type === "buyget";
  if (aBuyGet !== bBuyGet) {
    return aBuyGet ? -1 : 1;
  }

  const aManual = linkOrder.has(a.id);
  const bManual = linkOrder.has(b.id);
  if (aManual !== bManual) {
    return aManual ? -1 : 1;
  }
  if (aManual) {
    return (linkOrder.get(a.id) ?? 0) - (linkOrder.get(b.id) ?? 0);
  }
  return a.createdAt.getTime() - b.createdAt.getTime();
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
  const ordered = [...promotions].sort((a, b) =>
    compareCartPromotions(a, b, linkOrder)
  );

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
  const segmentMatchCache = new Map<string, boolean | "error">();
  const matchesSegment = async (segmentId: string): Promise<boolean | "error"> => {
    const customerId = cart.customerId;
    if (!customerId) {
      return false;
    }
    const cacheKey = `${segmentId}\u0000${customerId}`;
    const cached = segmentMatchCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    try {
      // `customerMatchesSegmentForStore` returns false for a missing or
      // deleted segment, which is indistinguishable from a non-match. Resolve
      // existence first so deleted/cross-store segments fail closed for every
      // operator, including ne/nin.
      await getCustomerSegmentForStore(db, storeId, segmentId);
      const matched = await customerMatchesSegmentForStore(
        db,
        storeId,
        segmentId,
        customerId
      );
      segmentMatchCache.set(cacheKey, matched);
      return matched;
    } catch {
      // Missing, deleted or corrupt segments must never widen eligibility.
      segmentMatchCache.set(cacheKey, "error");
      return "error";
    }
  };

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
    let cartRulesMatch = true;
    for (const rule of cartRules) {
      if (
        !(await evaluateCartRule(rule, {
          cart,
          itemSubtotal,
          cartTotal,
          itemCount,
          matchesSegment,
        }))
      ) {
        cartRulesMatch = false;
        break;
      }
    }
    if (!cartRulesMatch) {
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
    promotionId: promotionRow.id,
    amount,
    isTaxInclusive: promotionRow.isTaxInclusive,
    description: promotionRow.code
      ? `Promotion ${promotionRow.code}`
      : "Automatic promotion",
    providerId: "promotion",
  };
}

async function evaluateCartRule(
  rule: PromotionRuleRow,
  context: {
    cart: CartRow;
    itemSubtotal: number;
    cartTotal: number;
    itemCount: number;
    matchesSegment: (segmentId: string) => Promise<boolean | "error">;
  }
): Promise<boolean> {
  if (rule.attribute === "customer.segment_id") {
    return await evaluateCustomerSegmentRule(rule, context);
  }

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

async function evaluateCustomerSegmentRule(
  rule: PromotionRuleRow,
  context: {
    cart: CartRow;
    matchesSegment: (segmentId: string) => Promise<boolean | "error">;
  }
): Promise<boolean> {
  // Guests never match a customer segment, including negative operators.
  if (!context.cart.customerId) {
    return false;
  }
  if (rule.values.length === 0) {
    return false;
  }

  const matches: boolean[] = [];
  for (const value of rule.values) {
    const result = await context.matchesSegment(String(value));
    if (result === "error") {
      return false;
    }
    matches.push(result);
  }

  switch (rule.operator) {
    case "eq":
    case "in":
      return matches.some(Boolean);
    case "ne":
    case "nin":
      return matches.every((matched) => !matched);
    default:
      return false;
  }
}

function evaluateItemRule(
  rule: PromotionRuleRow,
  item: CartLineRow
): boolean {
  let actual: string | null;
  switch (rule.attribute) {
    case "item.productId":
      actual = item.productId ?? null;
      break;
    case "item.productTypeId":
      actual = item.productTypeId ?? null;
      break;
    case "item.variantId":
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
