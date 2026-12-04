import type {
  CartDTO,
  CartLineItemDTO,
  HostCartAdjustment,
  LineDiscountPercentAction,
  MerchantRule,
  MerchantRuleConditions,
} from "@edgecart/contract";

/**
 * Merchant rule DSL (P5).
 *
 * The DSL is intentionally declarative: merchants configure conditions and a
 * single action per rule, and the host evaluates them against a cart. There is
 * no merchant-authored JavaScript. Request shape, enum, range and cross-field
 * validation live in `@edgecart/api-schemas`; evaluation is deterministic:
 * rules run in document order, each discount sees the remaining
 * (post-previous-adjustment) base, and everything that cannot apply is
 * reported in `dropped` instead of throwing during a cart read.
 */

export const MERCHANT_RULES_VERSION = 1;
export const MERCHANT_RULES_MAX_ADJUSTMENTS = 100;

export interface MerchantRuleDrop {
  ruleId: string;
  reason: string;
}

export interface MerchantRuleBlock {
  ruleId: string;
  reason: string;
}

export interface MerchantRuleEvaluation {
  adjustments: HostCartAdjustment[];
  block?: MerchantRuleBlock;
  /**
   * Rules whose conditions matched and that contributed a discount or a
   * checkout block. Rules that matched but produced nothing are in `dropped`.
   */
  matched: string[];
  dropped: MerchantRuleDrop[];
}

function cartItemCount(cart: CartDTO): number {
  return cart.items.reduce((sum, item) => sum + item.quantity, 0);
}

function matchesConditions(
  conditions: MerchantRuleConditions,
  cart: CartDTO
): boolean {
  if (
    conditions.currencyCode !== undefined &&
    cart.currencyCode !== conditions.currencyCode
  ) {
    return false;
  }

  const subtotal = cart.subtotal;
  if (
    conditions.subtotalMin !== undefined &&
    subtotal < conditions.subtotalMin
  ) {
    return false;
  }
  if (
    conditions.subtotalMax !== undefined &&
    subtotal > conditions.subtotalMax
  ) {
    return false;
  }

  const itemCount = cartItemCount(cart);
  if (
    conditions.itemCountMin !== undefined &&
    itemCount < conditions.itemCountMin
  ) {
    return false;
  }
  if (
    conditions.itemCountMax !== undefined &&
    itemCount > conditions.itemCountMax
  ) {
    return false;
  }

  if (conditions.productIds !== undefined) {
    const productIds = new Set(conditions.productIds);
    if (
      !cart.items.some(
        (item) => item.productId !== null && productIds.has(item.productId)
      )
    ) {
      return false;
    }
  }
  if (conditions.variantIds !== undefined) {
    const variantIds = new Set(conditions.variantIds);
    if (
      !cart.items.some(
        (item) => item.variantId !== null && variantIds.has(item.variantId)
      )
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Remaining discountable base per line: subtotal minus every adjustment
 * already on the cart (promotions, plugin or earlier merchant rules). Lines
 * flagged non-discountable keep a zero base.
 */
function initialRemainingBase(cart: CartDTO): Map<string, number> {
  const remaining = new Map<string, number>();
  for (const item of cart.items) {
    if (!item.isDiscountable) {
      remaining.set(item.id, 0);
      continue;
    }
    const adjusted = item.adjustments.reduce(
      (sum, adjustment) => sum + adjustment.amount,
      0
    );
    remaining.set(item.id, Math.max(0, item.subtotal - adjusted));
  }
  return remaining;
}

function lineHasTarget(
  action: LineDiscountPercentAction,
  item: CartLineItemDTO
): boolean {
  const productIds = action.productIds;
  const variantIds = action.variantIds;
  if (productIds === undefined && variantIds === undefined) {
    return true;
  }
  const productMatch =
    productIds !== undefined &&
    item.productId !== null &&
    productIds.includes(item.productId);
  const variantMatch =
    variantIds !== undefined &&
    item.variantId !== null &&
    variantIds.includes(item.variantId);
  return productMatch || variantMatch;
}

function lineTargets(
  action: LineDiscountPercentAction,
  cart: CartDTO,
  remaining: Map<string, number>
): { matched: CartLineItemDTO[]; hasTarget: boolean } {
  const matched: CartLineItemDTO[] = [];
  let hasTarget = false;
  for (const item of cart.items) {
    if (!item.isDiscountable || !lineHasTarget(action, item)) {
      continue;
    }
    hasTarget = true;
    if ((remaining.get(item.id) ?? 0) > 0) {
      matched.push(item);
    }
  }
  return { matched, hasTarget };
}

function orderTargets(
  cart: CartDTO,
  remaining: Map<string, number>
): CartLineItemDTO[] {
  return cart.items.filter(
    (item) => item.isDiscountable && (remaining.get(item.id) ?? 0) > 0
  );
}

/**
 * A percentage discount, rounded down, with a one-minor-unit floor once the
 * base is positive. Never exceeds the base.
 */
function percentAmount(base: number, percent: number): number {
  if (base <= 0) {
    return 0;
  }
  return Math.min(base, Math.max(1, Math.floor((base * percent) / 100)));
}

/**
 * Mirrors `applyCartAdjustments` order-discount distribution exactly:
 * proportional floor shares, then the rounding remainder handed to lines with
 * capacity in cart order. The simulated remaining bases therefore stay equal
 * to the host's view as rules stack.
 */
function allocateOrderAmount(
  amount: number,
  targets: CartLineItemDTO[],
  remaining: Map<string, number>
): Map<string, number> {
  const base = targets.reduce(
    (sum, item) => sum + (remaining.get(item.id) ?? 0),
    0
  );
  const allocations = new Map<string, number>();
  if (base <= 0) {
    return allocations;
  }

  let distributed = 0;
  for (const item of targets) {
    const available = remaining.get(item.id) ?? 0;
    const share = Math.min(
      available,
      Math.floor((amount * available) / base)
    );
    allocations.set(item.id, share);
    distributed += share;
  }

  let leftover = amount - distributed;
  for (const item of targets) {
    if (leftover <= 0) {
      break;
    }
    const available = remaining.get(item.id) ?? 0;
    const current = allocations.get(item.id) ?? 0;
    const extra = Math.min(available - current, leftover);
    if (extra > 0) {
      allocations.set(item.id, current + extra);
      leftover -= extra;
    }
  }
  return allocations;
}

function adjustmentAmount(
  kind: HostCartAdjustment["kind"],
  currency: string,
  minorUnits: number,
  options: { targetId?: string; code?: string; message?: string } = {}
): HostCartAdjustment {
  return {
    kind,
    ...(options.targetId !== undefined
      ? { targetId: options.targetId }
      : {}),
    ...(options.code !== undefined ? { code: options.code } : {}),
    ...(options.message !== undefined ? { message: options.message } : {}),
    amount: { currency, minorUnits },
  };
}

/**
 * Evaluates rules in document order against a cart.
 *
 * - Conditions in `when` are ANDed; an empty `when` matches every cart.
 *   `subtotal_min`/`subtotal_max` compare against `CartDTO.subtotal` (line
 *   subtotals plus shipping, before discounts) and `item_count_*` against the
 *   sum of line quantities.
 * - Percent and amount discounts use the base remaining after promotions and
 *   previously applied merchant rules, so stacked rules cannot oversell.
 * - An `order_discount_amount` larger than the remaining discountable base is
 *   dropped (`amount_exceeds_remaining_base`) rather than silently capped:
 *   either the configured amount applies exactly or the rule has no effect.
 * - Discounts that cannot apply are reported in `dropped`; they never throw,
 *   so a cart read cannot fail because of a rule that no longer fits.
 * - `block_checkout` always blocks; the first matching block rule wins. The
 *   block does not suppress discounts, because cart display still shows them
 *   and only checkout enforces the block.
 * - `matched` contains condition-matching rules that produced an adjustment
 *   or a block; discount rules that could not apply appear only in `dropped`.
 * - At most {@link MERCHANT_RULES_MAX_ADJUSTMENTS} adjustments are emitted; a
 *   rule that would overflow the cap is dropped (`adjustment_limit`).
 */
export function evaluateMerchantRules(
  rules: MerchantRule[],
  cart: CartDTO
): MerchantRuleEvaluation {
  const adjustments: HostCartAdjustment[] = [];
  const matched: string[] = [];
  const dropped: MerchantRuleDrop[] = [];
  const remaining = initialRemainingBase(cart);
  let block: MerchantRuleBlock | undefined;

  for (const rule of rules) {
    if (!rule.enabled) {
      continue;
    }
    if (!matchesConditions(rule.when, cart)) {
      continue;
    }

    const action = rule.then;
    const base = {
      ...(action.type !== "block_checkout" && action.code !== undefined
        ? { code: action.code }
        : {}),
      ...(rule.name !== undefined ? { message: rule.name } : {}),
    };

    if (action.type === "block_checkout") {
      if (!block) {
        block = { ruleId: rule.id, reason: action.reason };
      }
      matched.push(rule.id);
      continue;
    }

    if (action.type === "line_discount_percent") {
      const { matched: targets, hasTarget } = lineTargets(
        action,
        cart,
        remaining
      );
      if (!hasTarget) {
        dropped.push({ ruleId: rule.id, reason: "no_matching_lines" });
        continue;
      }
      if (targets.length === 0) {
        dropped.push({ ruleId: rule.id, reason: "no_discountable_base" });
        continue;
      }
      if (
        adjustments.length + targets.length >
        MERCHANT_RULES_MAX_ADJUSTMENTS
      ) {
        dropped.push({ ruleId: rule.id, reason: "adjustment_limit" });
        continue;
      }

      for (const item of targets) {
        const available = remaining.get(item.id) ?? 0;
        const amount = percentAmount(available, action.percent);
        if (amount <= 0) {
          continue;
        }
        adjustments.push(
          adjustmentAmount("line_discount", cart.currencyCode, amount, {
            targetId: item.id,
            ...base,
          })
        );
        remaining.set(item.id, available - amount);
      }
      matched.push(rule.id);
      continue;
    }

    const targets = orderTargets(cart, remaining);
    if (targets.length === 0) {
      dropped.push({ ruleId: rule.id, reason: "no_discountable_base" });
      continue;
    }
    if (adjustments.length >= MERCHANT_RULES_MAX_ADJUSTMENTS) {
      dropped.push({ ruleId: rule.id, reason: "adjustment_limit" });
      continue;
    }

    const totalBase = targets.reduce(
      (sum, item) => sum + (remaining.get(item.id) ?? 0),
      0
    );

    if (action.type === "order_discount_amount") {
      if (action.amountMinor > totalBase) {
        dropped.push({
          ruleId: rule.id,
          reason: "amount_exceeds_remaining_base",
        });
        continue;
      }
      adjustments.push(
        adjustmentAmount(
          "order_discount",
          cart.currencyCode,
          action.amountMinor,
          base
        )
      );
      for (const [itemId, amount] of allocateOrderAmount(
        action.amountMinor,
        targets,
        remaining
      )) {
        remaining.set(itemId, (remaining.get(itemId) ?? 0) - amount);
      }
      matched.push(rule.id);
      continue;
    }

    const amount = percentAmount(totalBase, action.percent);
    if (amount <= 0) {
      dropped.push({ ruleId: rule.id, reason: "no_discountable_base" });
      continue;
    }
    adjustments.push(
      adjustmentAmount("order_discount", cart.currencyCode, amount, base)
    );
    for (const [itemId, share] of allocateOrderAmount(
      amount,
      targets,
      remaining
    )) {
      remaining.set(itemId, (remaining.get(itemId) ?? 0) - share);
    }
    matched.push(rule.id);
  }

  return {
    adjustments,
    ...(block ? { block } : {}),
    matched,
    dropped,
  };
}
