import { PROMOTION_RULE_OPERATORS } from "@edgecart/contract";
import type {
  Metadata,
  PromotionRuleDTO,
  PromotionRuleOperator,
} from "@edgecart/contract";

/** Matches the server's `attribute` limit in `promotionRuleSchema`. */
const MAX_ATTRIBUTE_LENGTH = 120;
/** Guardrail for string values before they are sent as a rule payload. */
const MAX_STRING_VALUE_LENGTH = 120;

export interface EditableRule {
  id?: string;
  attribute: string;
  operator: PromotionRuleOperator;
  values: (string | number)[];
  metadata?: Metadata;
}

export function ruleKey(rule: {
  attribute: string;
  operator: string;
  values: (string | number)[];
}): string {
  return `${rule.attribute}\u0000${rule.operator}\u0000${JSON.stringify(rule.values)}`;
}

export function formatRule(rule: PromotionRuleDTO): EditableRule {
  return {
    id: rule.id,
    attribute: rule.attribute,
    operator: rule.operator as PromotionRuleOperator,
    values: rule.values,
    metadata: rule.metadata,
  };
}

export function parseRules(text: string): EditableRule[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Rules must be valid JSON.");
  }

  if (!Array.isArray(parsed)) {
    throw new Error("Rules must be a JSON array.");
  }

  const seen = new Set<string>();

  return parsed.map((entry, index) => {
    const label = `Rule ${index + 1}`;
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error(`${label} must be an object.`);
    }

    const record = entry as Record<string, unknown>;
    if (typeof record.attribute !== "string" || !record.attribute.trim()) {
      throw new Error(`${label} needs a non-empty attribute.`);
    }
    const attribute = record.attribute.trim();
    if (attribute.length > MAX_ATTRIBUTE_LENGTH) {
      throw new Error(
        `${label} attribute must be at most ${MAX_ATTRIBUTE_LENGTH} characters.`
      );
    }
    if (
      typeof record.operator !== "string" ||
      !PROMOTION_RULE_OPERATORS.includes(
        record.operator as PromotionRuleOperator
      )
    ) {
      throw new Error(
        `${label} operator must be one of: ${PROMOTION_RULE_OPERATORS.join(", ")}.`
      );
    }
    if (!Array.isArray(record.values) || record.values.length === 0) {
      throw new Error(`${label} needs a non-empty values array.`);
    }

    const values = record.values.map((value, valueIndex) => {
      if (typeof value === "number" && Number.isFinite(value)) {
        return value;
      }
      if (typeof value === "string") {
        if (value.length > MAX_STRING_VALUE_LENGTH) {
          throw new Error(
            `${label} value ${valueIndex + 1} must be at most ${MAX_STRING_VALUE_LENGTH} characters.`
          );
        }
        return value;
      }
      throw new Error(`${label} values must be strings or numbers.`);
    });

    if (record.id !== undefined && typeof record.id !== "string") {
      throw new Error(`${label} id must be a string.`);
    }

    let metadata: Metadata | undefined;
    if (record.metadata !== undefined) {
      if (
        typeof record.metadata !== "object" ||
        record.metadata === null ||
        Array.isArray(record.metadata)
      ) {
        throw new Error(`${label} metadata must be an object.`);
      }
      metadata = record.metadata as Metadata;
    }

    const rule: EditableRule = {
      ...(record.id ? { id: record.id as string } : {}),
      attribute,
      operator: record.operator as PromotionRuleOperator,
      values,
      ...(metadata ? { metadata } : {}),
    };

    const key = ruleKey(rule);
    if (seen.has(key)) {
      throw new Error(`${label} duplicates another rule.`);
    }
    seen.add(key);

    return rule;
  });
}
