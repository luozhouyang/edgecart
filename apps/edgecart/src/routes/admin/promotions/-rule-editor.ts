import { PROMOTION_RULE_OPERATORS } from "@edgecart/contract";
import type {
  Metadata,
  PromotionRuleDTO,
  PromotionRuleOperator,
} from "@edgecart/contract";

/** Matches the server's `attribute` limit in `promotionRuleSchema`. */
const MAX_ATTRIBUTE_LENGTH = 120;

export interface EditableRule {
  id?: string;
  attribute: string;
  operator: PromotionRuleOperator;
  values: (string | number)[];
  metadata?: Metadata;
}

/**
 * Order-independent JSON for metadata comparison. Metadata is a free-form
 * record, so `JSON.stringify` alone would report a change when the same keys
 * are sent in a different order.
 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function ruleKey(rule: {
  attribute: string;
  operator: string;
  values: (string | number)[];
  metadata?: Metadata;
}): string {
  return `${rule.attribute}\u0000${rule.operator}\u0000${JSON.stringify(rule.values)}\u0000${stableStringify(rule.metadata ?? {})}`;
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

  const seenKeys = new Set<string>();
  const seenIds = new Set<string>();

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

    const values = record.values.map((value) => {
      if (typeof value === "number" && Number.isFinite(value)) {
        return value;
      }
      if (typeof value === "string") {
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
    if (seenKeys.has(key)) {
      throw new Error(`${label} duplicates another rule.`);
    }
    seenKeys.add(key);

    if (rule.id) {
      if (seenIds.has(rule.id)) {
        throw new Error(`${label} reuses another rule's id.`);
      }
      seenIds.add(rule.id);
    }

    return rule;
  });
}

export interface PromotionRuleDiff {
  toCreate: EditableRule[];
  toDelete: string[];
}

/**
 * Plan the create/delete calls for a rules JSON edit. Creates run before
 * deletes in the caller so a rejected create cannot remove existing rules.
 */
export function diffPromotionRules(
  existing: readonly PromotionRuleDTO[],
  next: readonly EditableRule[]
): PromotionRuleDiff {
  const byId = new Map(existing.map((rule) => [rule.id, rule]));
  const byKey = new Map(existing.map((rule) => [ruleKey(rule), rule]));
  const toDelete = new Set(existing.map((rule) => rule.id));
  const toCreate: EditableRule[] = [];

  for (const rule of next) {
    const byIdMatch = rule.id ? byId.get(rule.id) : undefined;
    const match = byIdMatch ?? byKey.get(ruleKey(rule));

    if (!match) {
      toCreate.push(rule);
      continue;
    }

    if (ruleKey(match) === ruleKey(rule)) {
      toDelete.delete(match.id);
      continue;
    }

    // The key changed: the replacement is created first, and the old row
    // stays in toDelete so it is removed afterwards.
    toCreate.push(rule);
  }

  return { toCreate, toDelete: [...toDelete] };
}
