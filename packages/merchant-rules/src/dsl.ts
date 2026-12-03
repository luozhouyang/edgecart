import {
  CommerceError,
  type CartDTO,
  type CartLineItemDTO,
  type LineDiscountPercentAction,
  type MerchantRule,
  type MerchantRuleAction,
  type MerchantRuleConditions,
  type MerchantRuleDocument,
} from "@edgecart/commerce-core";
import type { HostCartAdjustment } from "@edgecart/commerce-cart";

export type {
  BlockCheckoutAction,
  LineDiscountPercentAction,
  MerchantRule,
  MerchantRuleAction,
  MerchantRuleConditions,
  MerchantRuleDocument,
  OrderDiscountAmountAction,
  OrderDiscountPercentAction,
} from "@edgecart/commerce-core";

/**
 * Merchant rule DSL (P5).
 *
 * The DSL is intentionally declarative: merchants configure conditions and a
 * single action per rule, and the host evaluates them against a cart. There is
 * no merchant-authored JavaScript. Parsing is strict (unknown fields are
 * rejected) so a typo cannot silently change pricing, and evaluation is
 * deterministic: rules run in document order, each discount sees the remaining
 * (post-previous-adjustment) base, and everything that cannot apply is
 * reported in `dropped` instead of throwing during a cart read.
 */

export const MERCHANT_RULES_VERSION = 1;
export const MERCHANT_RULES_MAX_RULES = 50;
export const MERCHANT_RULES_MAX_ADJUSTMENTS = 100;
export const MERCHANT_RULES_MAX_BYTES = 32 * 1024;
export const MERCHANT_RULE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;

/** Parse/evaluation failures are `invalid_data` errors with this code. */
export class MerchantRuleError extends CommerceError {
  constructor(message: string) {
    super("invalid_data", message, "merchant_rules_invalid");
    this.name = "MerchantRuleError";
  }
}

export interface ParsedMerchantRuleDocument extends MerchantRuleDocument {
  /** Canonical `{rules: [...]}` JSON used for the 32KB size bound. */
  serialized: string;
}

/**
 * Untrusted rule document input. Every field is optional because the body is
 * validated at runtime; objects are otherwise shaped like {@link
 * MerchantRuleDocument}.
 */
export interface MerchantRuleDocumentInput {
  rules?: MerchantRuleInput[];
}

/** Untrusted rule input; every field is optional. */
export interface MerchantRuleInput {
  id?: string;
  name?: string;
  enabled?: boolean;
  when?: MerchantRuleConditionsInput;
  then?: MerchantRuleActionInput;
}

/** Untrusted `when` input; every field is optional. */
export interface MerchantRuleConditionsInput {
  currency_code?: string;
  subtotal_min?: number;
  subtotal_max?: number;
  item_count_min?: number;
  item_count_max?: number;
  product_ids?: string[];
  variant_ids?: string[];
}

/** Untrusted `then` input; every field is optional. */
export interface MerchantRuleActionInput {
  type?: string;
  percent?: number;
  amount_minor?: number;
  code?: string;
  product_ids?: string[];
  variant_ids?: string[];
  reason?: string;
}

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

const RULE_KEYS = new Set(["id", "name", "enabled", "when", "then"]);
const WHEN_KEYS = new Set([
  "currency_code",
  "subtotal_min",
  "subtotal_max",
  "item_count_min",
  "item_count_max",
  "product_ids",
  "variant_ids",
]);
const ACTION_KEYS: Record<MerchantRuleAction["type"], Set<string>> = {
  order_discount_percent: new Set(["type", "percent", "code"]),
  order_discount_amount: new Set(["type", "amount_minor", "code"]),
  line_discount_percent: new Set([
    "type",
    "percent",
    "product_ids",
    "variant_ids",
    "code",
  ]),
  block_checkout: new Set(["type", "reason"]),
};

function fail(path: string, message: string): never {
  throw new MerchantRuleError(`${path} ${message}`);
}

function objectAt<T extends object>(value: T, path: string): T {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail(path, "must be an object");
  }
  return value;
}

function assertKnownKeys(
  value: object,
  allowed: Set<string>,
  path: string
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail(path, `contains unknown field "${key}"`);
    }
  }
}

function charLength(value: string): number {
  return [...value].length;
}

function readString<T extends object, K extends keyof T & string>(
  value: T,
  field: K,
  path: string,
  maxChars: number,
  minChars = 0
): string | undefined {
  const raw = value[field];
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== "string") {
    fail(`${path}.${field}`, "must be a string");
  }
  const length = charLength(raw);
  if (length < minChars || length > maxChars) {
    fail(
      `${path}.${field}`,
      `must be between ${minChars} and ${maxChars} characters`
    );
  }
  return raw;
}

function readNonNegativeInteger<T extends object, K extends keyof T & string>(
  value: T,
  field: K,
  path: string
): number | undefined {
  const raw = value[field];
  if (raw === undefined) {
    return undefined;
  }
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw < 0
  ) {
    fail(`${path}.${field}`, "must be a non-negative integer");
  }
  return raw;
}

function readPositiveInteger<T extends object, K extends keyof T & string>(
  value: T,
  field: K,
  path: string
): number {
  const raw = value[field];
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw <= 0
  ) {
    fail(`${path}.${field}`, "must be a positive integer");
  }
  return raw;
}

function readPercent<T extends { percent?: number }>(
  value: T,
  path: string
): number {
  const raw = value.percent;
  if (
    typeof raw !== "number" ||
    !Number.isFinite(raw) ||
    raw <= 0 ||
    raw > 100
  ) {
    fail(`${path}.percent`, "must be a number greater than 0 and at most 100");
  }
  return raw;
}

function readStringArray<T extends object, K extends keyof T & string>(
  value: T,
  field: K,
  path: string
): string[] | undefined {
  const raw = value[field];
  if (raw === undefined) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    fail(`${path}.${field}`, "must be an array of strings");
  }
  if (raw.length > 50) {
    fail(`${path}.${field}`, "must contain at most 50 entries");
  }
  const entries: string[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const entry = raw[index];
    if (typeof entry !== "string" || entry.length === 0) {
      fail(`${path}.${field}[${index}]`, "must be a non-empty string");
    }
    entries.push(entry);
  }
  return entries;
}

function parseConditions(
  value: MerchantRuleConditionsInput,
  path: string
): MerchantRuleConditions {
  const raw = objectAt(value, path);
  assertKnownKeys(raw, WHEN_KEYS, path);

  const conditions: MerchantRuleConditions = {};

  const currencyCode = readString(raw, "currency_code", path, 3, 3);
  if (currencyCode !== undefined) {
    if (!/^[a-z]{3}$/.test(currencyCode)) {
      fail(
        `${path}.currency_code`,
        "must be a lowercase three-letter currency code"
      );
    }
    conditions.currency_code = currencyCode;
  }

  const subtotalMin = readNonNegativeInteger(raw, "subtotal_min", path);
  if (subtotalMin !== undefined) conditions.subtotal_min = subtotalMin;
  const subtotalMax = readNonNegativeInteger(raw, "subtotal_max", path);
  if (subtotalMax !== undefined) conditions.subtotal_max = subtotalMax;
  if (
    subtotalMin !== undefined &&
    subtotalMax !== undefined &&
    subtotalMin > subtotalMax
  ) {
    fail(`${path}.subtotal_min`, "must not be greater than subtotal_max");
  }

  const itemCountMin = readNonNegativeInteger(raw, "item_count_min", path);
  if (itemCountMin !== undefined) conditions.item_count_min = itemCountMin;
  const itemCountMax = readNonNegativeInteger(raw, "item_count_max", path);
  if (itemCountMax !== undefined) conditions.item_count_max = itemCountMax;
  if (
    itemCountMin !== undefined &&
    itemCountMax !== undefined &&
    itemCountMin > itemCountMax
  ) {
    fail(`${path}.item_count_min`, "must not be greater than item_count_max");
  }

  const productIds = readStringArray(raw, "product_ids", path);
  if (productIds !== undefined) conditions.product_ids = productIds;
  const variantIds = readStringArray(raw, "variant_ids", path);
  if (variantIds !== undefined) conditions.variant_ids = variantIds;

  return conditions;
}

function isActionType(value: string): value is MerchantRuleAction["type"] {
  return Object.prototype.hasOwnProperty.call(ACTION_KEYS, value);
}

function parseAction(
  value: MerchantRuleActionInput,
  path: string
): MerchantRuleAction {
  const raw = objectAt(value, path);
  const type = raw.type;
  if (typeof type !== "string") {
    fail(`${path}.type`, "must be a string");
  }
  if (!isActionType(type)) {
    fail(`${path}.type`, `must be one of: ${Object.keys(ACTION_KEYS).join(", ")}`);
  }
  const actionType = type;
  assertKnownKeys(raw, ACTION_KEYS[actionType], path);

  switch (actionType) {
    case "order_discount_percent": {
      const percent = readPercent(raw, path);
      const code = readString(raw, "code", path, 100);
      return {
        type: actionType,
        percent,
        ...(code !== undefined ? { code } : {}),
      };
    }
    case "order_discount_amount": {
      const amount = readPositiveInteger(raw, "amount_minor", path);
      const code = readString(raw, "code", path, 100);
      return {
        type: actionType,
        amount_minor: amount,
        ...(code !== undefined ? { code } : {}),
      };
    }
    case "line_discount_percent": {
      const percent = readPercent(raw, path);
      const productIds = readStringArray(raw, "product_ids", path);
      const variantIds = readStringArray(raw, "variant_ids", path);
      const code = readString(raw, "code", path, 100);
      return {
        type: actionType,
        percent,
        ...(productIds !== undefined ? { product_ids: productIds } : {}),
        ...(variantIds !== undefined ? { variant_ids: variantIds } : {}),
        ...(code !== undefined ? { code } : {}),
      };
    }
    case "block_checkout": {
      const reason = readString(raw, "reason", path, 500, 1);
      if (reason === undefined) {
        fail(`${path}.reason`, "is required");
      }
      return { type: actionType, reason };
    }
  }
}

function parseRule(value: MerchantRuleInput, path: string): MerchantRule {
  const raw = objectAt(value, path);
  assertKnownKeys(raw, RULE_KEYS, path);

  const id = readString(raw, "id", path, 64, 1);
  if (id === undefined) {
    fail(`${path}.id`, "is required");
  }
  if (!MERCHANT_RULE_ID_PATTERN.test(id)) {
    fail(
      `${path}.id`,
      "must start with a lowercase letter and contain only lowercase letters, digits, underscores or dashes (max 64)"
    );
  }

  const name = readString(raw, "name", path, 100);

  let enabled = true;
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== "boolean") {
      fail(`${path}.enabled`, "must be a boolean");
    }
    enabled = raw.enabled;
  }

  if (raw.when === undefined) {
    fail(`${path}.when`, "is required");
  }
  const when = parseConditions(raw.when, `${path}.when`);

  if (raw.then === undefined) {
    fail(`${path}.then`, "is required");
  }
  const then = parseAction(raw.then, `${path}.then`);

  return {
    id,
    ...(name !== undefined ? { name } : {}),
    enabled,
    when,
    then,
  };
}

/**
 * Parses the top-level `{rules: Rule[]}` document. Every level is strict:
 * unknown fields, duplicate ids, invalid bounds, oversized documents and
 * malformed discriminants all raise {@link MerchantRuleError}.
 */
export function parseMerchantRuleDocument(
  input: MerchantRuleDocumentInput
): ParsedMerchantRuleDocument {
  const raw = objectAt(input, "document");
  assertKnownKeys(raw, new Set(["rules"]), "document");
  if (raw.rules === undefined) {
    fail("document.rules", "is required");
  }
  if (!Array.isArray(raw.rules)) {
    fail("document.rules", "must be an array");
  }
  if (raw.rules.length > MERCHANT_RULES_MAX_RULES) {
    fail(
      "document.rules",
      `must contain at most ${MERCHANT_RULES_MAX_RULES} rules`
    );
  }

  const ids = new Set<string>();
  const rules = raw.rules.map((entry, index) => {
    const rule = parseRule(entry, `document.rules[${index}]`);
    if (ids.has(rule.id)) {
      fail(`document.rules[${index}].id`, `duplicates rule id "${rule.id}"`);
    }
    ids.add(rule.id);
    return rule;
  });

  const serialized = JSON.stringify({ rules });
  if (new TextEncoder().encode(serialized).length > MERCHANT_RULES_MAX_BYTES) {
    fail(
      "document",
      `serialized rule set must not exceed ${MERCHANT_RULES_MAX_BYTES} bytes`
    );
  }

  return { rules, serialized };
}

/**
 * Accepts either the full document or a bare rule array at API boundaries.
 * Both shapes are normalized through the same strict parser.
 */
export function parseMerchantRuleList(
  input: MerchantRuleDocumentInput | MerchantRuleInput[]
): MerchantRule[] {
  return parseMerchantRuleDocument(
    Array.isArray(input) ? { rules: input } : input
  ).rules;
}

function cartItemCount(cart: CartDTO): number {
  return cart.items.reduce((sum, item) => sum + item.quantity, 0);
}

function matchesConditions(
  conditions: MerchantRuleConditions,
  cart: CartDTO
): boolean {
  if (
    conditions.currency_code !== undefined &&
    cart.currency_code !== conditions.currency_code
  ) {
    return false;
  }

  const subtotal = cart.subtotal;
  if (
    conditions.subtotal_min !== undefined &&
    subtotal < conditions.subtotal_min
  ) {
    return false;
  }
  if (
    conditions.subtotal_max !== undefined &&
    subtotal > conditions.subtotal_max
  ) {
    return false;
  }

  const itemCount = cartItemCount(cart);
  if (
    conditions.item_count_min !== undefined &&
    itemCount < conditions.item_count_min
  ) {
    return false;
  }
  if (
    conditions.item_count_max !== undefined &&
    itemCount > conditions.item_count_max
  ) {
    return false;
  }

  if (conditions.product_ids !== undefined) {
    const productIds = new Set(conditions.product_ids);
    if (
      !cart.items.some(
        (item) => item.product_id !== null && productIds.has(item.product_id)
      )
    ) {
      return false;
    }
  }
  if (conditions.variant_ids !== undefined) {
    const variantIds = new Set(conditions.variant_ids);
    if (
      !cart.items.some(
        (item) => item.variant_id !== null && variantIds.has(item.variant_id)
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
    if (!item.is_discountable) {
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
  const productIds = action.product_ids;
  const variantIds = action.variant_ids;
  if (productIds === undefined && variantIds === undefined) {
    return true;
  }
  const productMatch =
    productIds !== undefined &&
    item.product_id !== null &&
    productIds.includes(item.product_id);
  const variantMatch =
    variantIds !== undefined &&
    item.variant_id !== null &&
    variantIds.includes(item.variant_id);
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
    if (!item.is_discountable || !lineHasTarget(action, item)) {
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
    (item) => item.is_discountable && (remaining.get(item.id) ?? 0) > 0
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
          adjustmentAmount("line_discount", cart.currency_code, amount, {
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
      if (action.amount_minor > totalBase) {
        dropped.push({
          ruleId: rule.id,
          reason: "amount_exceeds_remaining_base",
        });
        continue;
      }
      adjustments.push(
        adjustmentAmount(
          "order_discount",
          cart.currency_code,
          action.amount_minor,
          base
        )
      );
      for (const [itemId, amount] of allocateOrderAmount(
        action.amount_minor,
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
      adjustmentAmount("order_discount", cart.currency_code, amount, base)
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
