import type {
  MetadataValue,
  PriceRuleOperator,
} from "@edgecart/contract";

/**
 * Attributes supported by Medusa-compatible price rules. Unknown attributes
 * fail closed so a stored rule can never widen eligibility by accident.
 *
 * Exported so the evaluator and callers that surface the supported set share
 * one source of truth.
 */
export const SUPPORTED_RULE_ATTRIBUTES: ReadonlySet<string> = new Set([
  "region.id",
  "currency_code",
  "customer.groups.id",
  "customer.id",
]);

export interface PriceRuleInput {
  attribute: string;
  value: string;
  operator: PriceRuleOperator;
}

export interface PriceListRuleInput {
  attribute: string;
  value: string;
}

/**
 * Values a rule is compared against. `currencyCode` is supplied by the
 * resolver rather than by callers because it always arrives as an argument.
 */
export interface PriceRuleEvaluationContext {
  regionId?: string | null;
  customerId?: string | null;
  customerGroupIds?: readonly string[];
  currencyCode?: string | null;
}

const NUMERIC_PATTERN = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

function isNumericString(value: string): boolean {
  return NUMERIC_PATTERN.test(value.trim());
}

/**
 * Numeric comparison when both operands are numeric, string comparison
 * otherwise. Values are trimmed before comparing.
 */
export function compareRuleValues(left: string, right: string): number {
  if (isNumericString(left) && isNumericString(right)) {
    return Number(left) - Number(right);
  }

  const a = left.trim();
  const b = right.trim();
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeRuleOperand(value: string, attribute: string): string {
  return attribute === "currency_code"
    ? value.trim().toLowerCase()
    : value.trim();
}

/**
 * Context values for one rule attribute. `null` means the context needed to
 * evaluate the rule is missing, which fails closed.
 */
function ruleCandidates(
  attribute: string,
  context: PriceRuleEvaluationContext
): string[] | null {
  switch (attribute) {
    case "region.id":
      return context.regionId ? [context.regionId] : null;
    case "currency_code":
      return context.currencyCode ? [context.currencyCode] : null;
    case "customer.id":
      return context.customerId ? [context.customerId] : null;
    case "customer.groups.id": {
      const groups = (context.customerGroupIds ?? []).filter(
        (groupId) => groupId.length > 0
      );
      return groups.length > 0 ? groups : null;
    }
    default:
      return null;
  }
}

function satisfiesOperator(
  candidate: string,
  operator: PriceRuleOperator,
  expected: string,
  attribute: string
): boolean {
  const left = normalizeRuleOperand(candidate, attribute);
  const right = normalizeRuleOperand(expected, attribute);

  switch (operator) {
    case "eq":
      return compareRuleValues(left, right) === 0;
    case "gte":
      return compareRuleValues(left, right) >= 0;
    case "lte":
      return compareRuleValues(left, right) <= 0;
    case "gt":
      return compareRuleValues(left, right) > 0;
    case "lt":
      return compareRuleValues(left, right) < 0;
    default:
      // Runtime values outside PRICE_RULE_OPERATORS fail closed.
      return false;
  }
}

/**
 * Evaluates a single `price_rule` as `context value <operator> rule value`.
 *
 * Every rule on a price is ANDed (see {@link evaluatePriceRules}); `priority`
 * only orders rules and never turns the conjunction into an alternative.
 * `customer.groups.id` matches when any of the buyer's groups satisfies the
 * operator. Unknown attributes and missing context fail closed.
 */
export function evaluatePriceRule(
  rule: PriceRuleInput,
  context: PriceRuleEvaluationContext
): boolean {
  if (!SUPPORTED_RULE_ATTRIBUTES.has(rule.attribute)) {
    return false;
  }

  const candidates = ruleCandidates(rule.attribute, context);
  if (!candidates) {
    return false;
  }

  return candidates.some((candidate) =>
    satisfiesOperator(candidate, rule.operator, rule.value, rule.attribute)
  );
}

/** All price rules must match; an empty list matches. */
export function evaluatePriceRules(
  rules: readonly PriceRuleInput[],
  context: PriceRuleEvaluationContext
): boolean {
  return rules.every((rule) => evaluatePriceRule(rule, context));
}

/**
 * `price_list_rule.value` is stored as JSON. Accept a JSON string array (the
 * current format) with a plain-string fallback for rows written earlier.
 */
export function parsePriceListRuleValues(value: string): string[] {
  try {
    const parsed: MetadataValue = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item): item is string => typeof item === "string"
      );
    }
    if (typeof parsed === "string") {
      return [parsed];
    }
    if (typeof parsed === "number" || typeof parsed === "boolean") {
      return [String(parsed)];
    }
    return [];
  } catch {
    return [value];
  }
}

/**
 * A price list rule matches when any of its values equals the context value
 * (Medusa's list-rule membership semantics). All rules on a list are ANDed by
 * {@link evaluatePriceListRules}; unknown attributes and missing context fail
 * closed.
 */
export function evaluatePriceListRule(
  rule: PriceListRuleInput,
  context: PriceRuleEvaluationContext
): boolean {
  if (!SUPPORTED_RULE_ATTRIBUTES.has(rule.attribute)) {
    return false;
  }

  const candidates = ruleCandidates(rule.attribute, context);
  if (!candidates) {
    return false;
  }

  const values = parsePriceListRuleValues(rule.value);
  if (values.length === 0) {
    return false;
  }

  return candidates.some((candidate) =>
    values.some(
      (value) =>
        compareRuleValues(
          normalizeRuleOperand(candidate, rule.attribute),
          normalizeRuleOperand(value, rule.attribute)
        ) === 0
    )
  );
}

/** All price list rules must match; an empty list matches. */
export function evaluatePriceListRules(
  rules: readonly PriceListRuleInput[],
  context: PriceRuleEvaluationContext
): boolean {
  return rules.every((rule) => evaluatePriceListRule(rule, context));
}
