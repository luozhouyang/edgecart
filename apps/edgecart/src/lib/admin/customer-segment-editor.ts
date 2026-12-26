import type {
  CustomerSegmentRuleCondition,
  CustomerSegmentRuleField,
  CustomerSegmentRuleGroup,
  CustomerSegmentRuleMatch,
  CustomerSegmentRuleOperator,
  CustomerSegmentRules,
} from "@edgecart/contract";
import {
  CUSTOMER_SEGMENT_RULE_OPERATORS,
  parseCustomerSegmentMetafieldField,
} from "@edgecart/contract";

const FIELD_LABELS: Record<string, string> = {
  "customer.email": "Email",
  "customer.email_domain": "Email domain",
  "customer.first_name": "First name",
  "customer.last_name": "Last name",
  "customer.country": "Country (default address)",
  "customer.created_at": "Created at",
  "customer.orders_count": "Orders count",
  "customer.total_spent": "Total spent (minor units)",
  "customer.first_order_at": "First order at",
  "customer.last_order_at": "Last order at",
  "customer.group_ids": "Customer group id",
};

export const METAFIELD_FIELD_OPTION = "customer.metafield";

export const OPERATOR_LABELS: Record<CustomerSegmentRuleOperator, string> = {
  eq: "equals",
  ne: "not equals",
  gt: "greater than",
  gte: "greater or equal",
  lt: "less than",
  lte: "less or equal",
  in: "in list",
  nin: "not in list",
  contains: "contains",
  starts_with: "starts with",
  ends_with: "ends with",
  before: "before",
  after: "after",
  within_last_days: "within last days",
  exists: "exists",
};

const TEXT_OPERATORS: CustomerSegmentRuleOperator[] = [
  "eq",
  "ne",
  "in",
  "nin",
  "contains",
  "starts_with",
  "ends_with",
  "exists",
];
const COUNTRY_OPERATORS: CustomerSegmentRuleOperator[] = [
  "eq",
  "ne",
  "in",
  "nin",
];
const NUMBER_OPERATORS: CustomerSegmentRuleOperator[] = [
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "nin",
];
const TIMESTAMP_OPERATORS: CustomerSegmentRuleOperator[] = [
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "nin",
  "before",
  "after",
  "within_last_days",
  "exists",
];
const GROUP_OPERATORS: CustomerSegmentRuleOperator[] = [
  "eq",
  "ne",
  "in",
  "nin",
];

const METAFIELD_OPERATORS: CustomerSegmentRuleOperator[] = [
  ...CUSTOMER_SEGMENT_RULE_OPERATORS,
];

const OPERATORS_BY_FIELD: Record<string, CustomerSegmentRuleOperator[]> = {
  "customer.email": TEXT_OPERATORS,
  "customer.email_domain": TEXT_OPERATORS,
  "customer.first_name": TEXT_OPERATORS,
  "customer.last_name": TEXT_OPERATORS,
  "customer.country": COUNTRY_OPERATORS,
  "customer.created_at": TIMESTAMP_OPERATORS,
  "customer.orders_count": NUMBER_OPERATORS,
  "customer.total_spent": NUMBER_OPERATORS,
  "customer.first_order_at": TIMESTAMP_OPERATORS,
  "customer.last_order_at": TIMESTAMP_OPERATORS,
  "customer.group_ids": GROUP_OPERATORS,
};

type FieldKind =
  | "text"
  | "country"
  | "number"
  | "timestamp"
  | "groups"
  | "metafield";

export function fieldKind(field: string): FieldKind {
  if (field === METAFIELD_FIELD_OPTION || field.startsWith("customer.metafield.")) {
    return "metafield";
  }
  if (field === "customer.country") return "country";
  if (field === "customer.orders_count" || field === "customer.total_spent") {
    return "number";
  }
  if (
    field === "customer.created_at" ||
    field === "customer.first_order_at" ||
    field === "customer.last_order_at"
  ) {
    return "timestamp";
  }
  if (field === "customer.group_ids") return "groups";
  return "text";
}

export function fieldLabel(field: string): string {
  if (FIELD_LABELS[field]) {
    return FIELD_LABELS[field]!;
  }
  if (field === METAFIELD_FIELD_OPTION) {
    return "Metafield";
  }
  const metafield = parseCustomerSegmentMetafieldField(field);
  if (metafield) {
    return `Metafield ${metafield.namespace}.${metafield.key}`;
  }
  return field;
}

export function operatorsForField(field: string): CustomerSegmentRuleOperator[] {
  if (field === METAFIELD_FIELD_OPTION || fieldKind(field) === "metafield") {
    return METAFIELD_OPERATORS;
  }
  return OPERATORS_BY_FIELD[field] ?? TEXT_OPERATORS;
}

export const MAX_DEPTH = 5;
const MAX_IN_VALUES = 100;
const MAX_CONDITIONS = 90;
const MAX_TEXT_VALUE_LENGTH = 320;

let editorIdSequence = 0;
function nextEditorId(prefix: string): string {
  editorIdSequence += 1;
  return `${prefix}_${editorIdSequence}`;
}

export interface EditorCondition {
  kind: "condition";
  id: string;
  field: string;
  metafieldNamespace: string;
  metafieldKey: string;
  operator: CustomerSegmentRuleOperator;
  value: string;
}

export interface EditorGroup {
  kind: "group";
  id: string;
  match: CustomerSegmentRuleMatch;
  children: EditorNode[];
}

export type EditorNode = EditorCondition | EditorGroup;

export function newCondition(): EditorCondition {
  return {
    kind: "condition",
    id: nextEditorId("cond"),
    field: "customer.email",
    metafieldNamespace: "",
    metafieldKey: "",
    operator: "eq",
    value: "",
  };
}

export function newGroup(): EditorGroup {
  return {
    kind: "group",
    id: nextEditorId("group"),
    match: "all",
    children: [newCondition()],
  };
}

function isRuleGroup(
  entry: CustomerSegmentRuleCondition | CustomerSegmentRuleGroup
): entry is CustomerSegmentRuleGroup {
  return "conditions" in entry;
}

function formatEditorValue(
  field: string,
  operator: CustomerSegmentRuleOperator,
  value: unknown
): string {
  if (operator === "exists") {
    return "";
  }
  if (operator === "in" || operator === "nin") {
    return Array.isArray(value) ? value.map(String).join(", ") : "";
  }
  if (fieldKind(field) === "number" && operator === "within_last_days") {
    return value === undefined || value === null ? "" : String(value);
  }
  return value === undefined || value === null ? "" : String(value);
}

export function rulesToEditor(rules: CustomerSegmentRules): EditorGroup {
  return {
    kind: "group",
    id: nextEditorId("group"),
    match: rules.match,
    children: rules.conditions.map((entry): EditorNode => {
      if (isRuleGroup(entry)) {
        return rulesToEditor(entry);
      }
      const metafield = parseCustomerSegmentMetafieldField(entry.field);
      return {
        kind: "condition",
        id: nextEditorId("cond"),
        field: metafield ? METAFIELD_FIELD_OPTION : entry.field,
        metafieldNamespace: metafield?.namespace ?? "",
        metafieldKey: metafield?.key ?? "",
        operator: entry.operator,
        value: formatEditorValue(entry.field, entry.operator, entry.value),
      };
    }),
  };
}

function conditionField(condition: EditorCondition): CustomerSegmentRuleField {
  if (condition.field !== METAFIELD_FIELD_OPTION) {
    return condition.field as CustomerSegmentRuleField;
  }
  const candidate = `customer.metafield.${condition.metafieldNamespace.trim()}.${condition.metafieldKey.trim()}`;
  if (!parseCustomerSegmentMetafieldField(candidate)) {
    throw new Error(
      "Metafield namespace and key must use letters, digits, underscores or hyphens (1-100 characters)."
    );
  }
  return candidate as CustomerSegmentRuleField;
}

function parseScalarValue(
  field: string,
  operator: CustomerSegmentRuleOperator,
  raw: string
): string | number {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`${fieldLabel(field)} needs a value.`);
  }
  if (operator === "within_last_days") {
    const days = Number(trimmed);
    if (!Number.isInteger(days) || days < 0 || days > 3650) {
      throw new Error("within_last_days must be an integer from 0 to 3650.");
    }
    return days;
  }
  const kind = fieldKind(field);
  if (kind === "number") {
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
      throw new Error(`${fieldLabel(field)} must be an integer.`);
    }
    if (parsed < 0) {
      throw new Error(`${fieldLabel(field)} cannot be negative.`);
    }
    return parsed;
  }
  if (kind === "country" && !/^[a-z]{2}$/i.test(trimmed)) {
    throw new Error("Country values must be two-letter country codes.");
  }
  if (kind === "country" || kind === "groups") {
    if (kind === "groups" && trimmed.length > 128) {
      throw new Error("Customer group ids must be at most 128 characters.");
    }
    return trimmed;
  }
  if (kind === "timestamp" || operator === "before" || operator === "after") {
    const parsed = /^\d+$/.test(trimmed)
      ? new Date(Number(trimmed))
      : new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new Error("Timestamp values must be valid ISO dates.");
    }
    return trimmed;
  }
  if (trimmed.length > MAX_TEXT_VALUE_LENGTH) {
    throw new Error(
      `Text values must be at most ${MAX_TEXT_VALUE_LENGTH} characters.`
    );
  }
  return trimmed;
}

function editorConditionToRule(
  condition: EditorCondition
): CustomerSegmentRuleCondition {
  const field = conditionField(condition);
  const operators = operatorsForField(condition.field);
  if (!operators.includes(condition.operator)) {
    throw new Error(
      `Operator ${condition.operator} is not valid for ${fieldLabel(condition.field)}.`
    );
  }
  if (condition.operator === "exists") {
    return { field, operator: condition.operator };
  }
  if (condition.operator === "in" || condition.operator === "nin") {
    const parts = condition.value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length === 0) {
      throw new Error(
        `${fieldLabel(condition.field)} needs at least one list value.`
      );
    }
    if (parts.length > MAX_IN_VALUES) {
      throw new Error(
        `${fieldLabel(condition.field)} accepts at most ${MAX_IN_VALUES} values.`
      );
    }
    return {
      field,
      operator: condition.operator,
      value: parts.map((part) =>
        parseScalarValue(field, "eq", part)
      ),
    };
  }
  return {
    field,
    operator: condition.operator,
    value: parseScalarValue(field, condition.operator, condition.value),
  };
}

function editorGroupToRules(
  group: EditorGroup,
  depth: number,
  state: { conditions: number } = { conditions: 0 }
): CustomerSegmentRuleGroup {
  if (depth > MAX_DEPTH) {
    throw new Error(`Rules cannot nest deeper than ${MAX_DEPTH} groups.`);
  }
  if (group.children.length === 0) {
    throw new Error("Each rule group needs at least one condition.");
  }
  return {
    match: group.match,
    conditions: group.children.map((child) => {
      if (child.kind === "group") {
        return editorGroupToRules(child, depth + 1, state);
      }
      state.conditions += 1;
      if (state.conditions > MAX_CONDITIONS) {
        throw new Error(
          `Rules can contain at most ${MAX_CONDITIONS} conditions.`
        );
      }
      return editorConditionToRule(child);
    }),
  };
}

export function buildRules(root: EditorGroup): CustomerSegmentRules {
  return editorGroupToRules(root, 0);
}

export function summarizeRules(rules: CustomerSegmentRules): string {
  let conditions = 0;
  const visit = (group: CustomerSegmentRuleGroup) => {
    for (const entry of group.conditions) {
      if (isRuleGroup(entry)) {
        visit(entry);
      } else {
        conditions += 1;
      }
    }
  };
  visit(rules);
  return `${rules.match === "all" ? "ALL" : "ANY"} · ${conditions} condition${
    conditions === 1 ? "" : "s"
  }`;
}
