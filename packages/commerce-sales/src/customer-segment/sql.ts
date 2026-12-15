import type {
  CustomerSegmentMetafieldField,
  CustomerSegmentRuleField,
  CustomerSegmentRuleOperator,
} from "@edgecart/contract";
import { parseCustomerSegmentMetafieldField } from "@edgecart/contract";
import {
  and,
  eq,
  gt,
  gte,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import {
  CommerceError,
  customer,
  customerAddress,
  customerGroup,
  customerGroupCustomer,
  customerStats,
  metafield,
  metafieldDefinition,
} from "@edgecart/commerce-core";
import type {
  SegmentRuleCondition,
  SegmentRuleGroup,
  SegmentRules,
} from "@edgecart/commerce-core";

/**
 * Dynamic segment rule compiler.
 *
 * Rules are stored as JSON and compiled into parameterized SQL. Only the
 * static fields and the strict `customer.metafield.<namespace>.<key>` field
 * shape are allowed; anything else fails closed instead of falling back to
 * raw SQL.
 */

export const SEGMENT_RULE_MAX_DEPTH = 5;
export const SEGMENT_RULE_MAX_IN_VALUES = 100;
/**
 * Condition budget from the acceptance criteria.
 */
export const SEGMENT_RULE_MAX_CONDITIONS = 90;
/**
 * Bound-parameter budget for rule values. Static conditions bind one value
 * (in/nin lists bind a single JSON parameter, exists binds none), metafield
 * conditions bind their owner-type/namespace/key pair plus typed branch
 * values, and fixed query parameters (storeId plus customerId or limit/offset)
 * add at most three more, so the total stays below D1's 100-parameter limit.
 */
export const SEGMENT_RULE_MAX_PARAMETERS = 90;

/** 4 fixed predicate params + at most 7 typed branch params. */
const METAFIELD_CONDITION_PARAMETER_COST = 11;
/** ownerType (definition + value), namespace and key. */
const METAFIELD_EXISTS_PARAMETER_COST = 4;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TEXT_VALUE_LENGTH = 320;

type SegmentOperator = CustomerSegmentRuleOperator;
type StaticField = Exclude<
  CustomerSegmentRuleField,
  CustomerSegmentMetafieldField
>;

export const SEGMENT_RULE_FIELDS: readonly StaticField[] = [
  "customer.email",
  "customer.email_domain",
  "customer.first_name",
  "customer.last_name",
  "customer.country",
  "customer.created_at",
  "customer.orders_count",
  "customer.total_spent",
  "customer.first_order_at",
  "customer.last_order_at",
  "customer.group_ids",
];

export const SEGMENT_RULE_OPERATORS: readonly SegmentOperator[] = [
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "nin",
  "contains",
  "starts_with",
  "ends_with",
  "before",
  "after",
  "within_last_days",
  "exists",
];

type FieldKind =
  | "text"
  | "country"
  | "number"
  | "timestamp"
  | "groups"
  | "metafield";

type FieldExpression = SQL | SQLiteColumn;

interface FieldDefinition {
  kind: FieldKind;
  /** Null for fields compiled to EXISTS subqueries. */
  expression: FieldExpression | null;
  operators: ReadonlySet<SegmentOperator>;
  metafield?: { namespace: string; key: string };
}

const TEXT_OPERATORS: ReadonlySet<SegmentOperator> = new Set([
  "eq",
  "ne",
  "in",
  "nin",
  "contains",
  "starts_with",
  "ends_with",
  "exists",
]);
const COUNTRY_OPERATORS: ReadonlySet<SegmentOperator> = new Set([
  "eq",
  "ne",
  "in",
  "nin",
]);
const NUMBER_OPERATORS: ReadonlySet<SegmentOperator> = new Set([
  "eq",
  "ne",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "nin",
]);
const TIMESTAMP_OPERATORS: ReadonlySet<SegmentOperator> = new Set([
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
]);
const GROUP_OPERATORS: ReadonlySet<SegmentOperator> = new Set([
  "eq",
  "ne",
  "in",
  "nin",
]);
const METAFIELD_OPERATORS: ReadonlySet<SegmentOperator> = new Set(
  SEGMENT_RULE_OPERATORS
);

const emailExpression = sql`lower(trim(${customer.email}))`;
const emailDomainExpression = sql`case when instr(trim(${customer.email}), '@') > 0 then lower(trim(substr(trim(${customer.email}), instr(trim(${customer.email}), '@') + 1))) else null end`;
const firstNameExpression = sql`lower(trim(${customer.firstName}))`;
const lastNameExpression = sql`lower(trim(${customer.lastName}))`;

const FIELD_DEFINITIONS: Record<StaticField, FieldDefinition> = {
  "customer.email": {
    kind: "text",
    expression: emailExpression,
    operators: TEXT_OPERATORS,
  },
  "customer.email_domain": {
    kind: "text",
    expression: emailDomainExpression,
    operators: TEXT_OPERATORS,
  },
  "customer.first_name": {
    kind: "text",
    expression: firstNameExpression,
    operators: TEXT_OPERATORS,
  },
  "customer.last_name": {
    kind: "text",
    expression: lastNameExpression,
    operators: TEXT_OPERATORS,
  },
  "customer.country": {
    kind: "country",
    expression: null,
    operators: COUNTRY_OPERATORS,
  },
  "customer.created_at": {
    kind: "timestamp",
    expression: customer.createdAt,
    operators: TIMESTAMP_OPERATORS,
  },
  "customer.orders_count": {
    kind: "number",
    // A customer with no orders has no customer_stats row; coalesce so
    // zero-value rules (eq 0, lte 0) still match them.
    expression: sql`coalesce(${customerStats.ordersCount}, 0)`,
    operators: NUMBER_OPERATORS,
  },
  "customer.total_spent": {
    kind: "number",
    expression: sql`coalesce(${customerStats.totalSpent}, 0)`,
    operators: NUMBER_OPERATORS,
  },
  "customer.first_order_at": {
    kind: "timestamp",
    expression: customerStats.firstOrderAt,
    operators: TIMESTAMP_OPERATORS,
  },
  "customer.last_order_at": {
    kind: "timestamp",
    expression: customerStats.lastOrderAt,
    operators: TIMESTAMP_OPERATORS,
  },
  "customer.group_ids": {
    kind: "groups",
    expression: null,
    operators: GROUP_OPERATORS,
  },
};

/**
 * Join condition every selection over `customer` must use, so statistics
 * fields resolve and no extra rows are produced (customer_stats has a
 * composite primary key of store + customer).
 */
export const customerStatsJoinCondition: SQL = and(
  eq(customerStats.storeId, customer.storeId),
  eq(customerStats.customerId, customer.id)
) as SQL;

function hasOwn(record: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function invalid(message: string): never {
  throw new CommerceError("invalid_data", message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function resolveFieldDefinition(field: string): FieldDefinition | null {
  if (hasOwn(FIELD_DEFINITIONS, field)) {
    return FIELD_DEFINITIONS[field as StaticField];
  }
  const parsed = parseCustomerSegmentMetafieldField(field);
  if (!parsed) {
    return null;
  }
  return {
    kind: "metafield",
    expression: null,
    operators: METAFIELD_OPERATORS,
    metafield: parsed,
  };
}

interface ValidationState {
  conditions: number;
  parameters: number;
}

/**
 * Validates a stored or incoming rule tree.
 *
 * Empty groups are rejected because an empty AND/OR would otherwise compile
 * to no WHERE clause (match everything) or to an ambiguous OR.
 */
export function validateSegmentRules(
  rules: unknown
): asserts rules is SegmentRules {
  if (!isPlainObject(rules)) {
    invalid("Segment rules must be an object");
  }
  validateGroup(rules, 0, { conditions: 0, parameters: 0 });
}

function validateGroup(
  group: Record<string, unknown>,
  depth: number,
  state: ValidationState
): void {
  if (depth > SEGMENT_RULE_MAX_DEPTH) {
    invalid(
      `Segment rules must not nest deeper than ${SEGMENT_RULE_MAX_DEPTH} groups`
    );
  }
  if (group.match !== "all" && group.match !== "any") {
    invalid("Segment rule match must be all or any");
  }
  const conditions = group.conditions;
  if (!Array.isArray(conditions)) {
    invalid("Segment rule conditions must be an array");
  }
  if (conditions.length === 0) {
    invalid("Segment rule groups must contain at least one condition");
  }

  for (const entry of conditions) {
    if (!isPlainObject(entry)) {
      invalid("Segment rule conditions must be objects");
    }
    if (hasOwn(entry, "conditions") || hasOwn(entry, "match")) {
      validateGroup(entry, depth + 1, state);
      continue;
    }
    validateCondition(entry, state);
  }
}

function validateCondition(
  condition: Record<string, unknown>,
  state: ValidationState
): void {
  state.conditions += 1;
  if (state.conditions > SEGMENT_RULE_MAX_CONDITIONS) {
    invalid(
      `Segment rules must contain at most ${SEGMENT_RULE_MAX_CONDITIONS} conditions`
    );
  }
  const field = condition.field;
  if (typeof field !== "string") {
    invalid(`Unsupported segment rule field: ${String(field)}`);
  }
  const definition = resolveFieldDefinition(field);
  if (!definition) {
    invalid(`Unsupported segment rule field: ${field}`);
  }
  const operator = condition.operator;
  if (
    typeof operator !== "string" ||
    !definition.operators.has(operator as SegmentOperator)
  ) {
    invalid(
      `Unsupported segment rule operator for ${field}: ${String(operator)}`
    );
  }

  const parameterCost =
    definition.kind === "metafield"
      ? operator === "exists"
        ? METAFIELD_EXISTS_PARAMETER_COST
        : METAFIELD_CONDITION_PARAMETER_COST
      : operator === "exists"
        ? 0
        : 1;
  state.parameters += parameterCost;
  if (state.parameters > SEGMENT_RULE_MAX_PARAMETERS) {
    invalid(
      `Segment rules exceed the ${SEGMENT_RULE_MAX_PARAMETERS}-parameter budget`
    );
  }

  if (operator === "exists") {
    return;
  }
  if (!hasOwn(condition, "value")) {
    invalid("Segment rule condition is missing a value");
  }
  validateConditionValue(
    definition,
    operator as SegmentOperator,
    condition.value
  );
}

function validateConditionValue(
  definition: FieldDefinition,
  operator: SegmentOperator,
  value: unknown
): void {
  if (definition.kind === "metafield") {
    validateMetafieldRuleValue(operator, value);
    return;
  }

  if (operator === "in" || operator === "nin") {
    if (!Array.isArray(value)) {
      invalid(`Segment rule ${operator} values must be an array`);
    }
    if (value.length === 0) {
      invalid(`Segment rule ${operator} requires at least one value`);
    }
    if (value.length > SEGMENT_RULE_MAX_IN_VALUES) {
      invalid(
        `Segment rule ${operator} accepts at most ${SEGMENT_RULE_MAX_IN_VALUES} values`
      );
    }
    for (const entry of value) {
      if (Array.isArray(entry) || isPlainObject(entry)) {
        invalid(`Segment rule ${operator} values must be scalars`);
      }
      normalizeScalar(definition.kind, operator, entry);
    }
    return;
  }

  if (Array.isArray(value) || isPlainObject(value)) {
    invalid(`Segment rule ${operator} values must be scalars`);
  }
  normalizeScalar(definition.kind, operator, value);
}

function validateMetafieldRuleValue(
  operator: SegmentOperator,
  value: unknown
): void {
  if (operator === "in" || operator === "nin") {
    if (!Array.isArray(value)) {
      invalid(`Segment rule ${operator} values must be an array`);
    }
    if (value.length === 0) {
      invalid(`Segment rule ${operator} requires at least one value`);
    }
    if (value.length > SEGMENT_RULE_MAX_IN_VALUES) {
      invalid(
        `Segment rule ${operator} accepts at most ${SEGMENT_RULE_MAX_IN_VALUES} values`
      );
    }
    for (const entry of value) {
      if (!isMetafieldScalar(entry)) {
        invalid(`Segment rule ${operator} values must be scalars`);
      }
    }
    return;
  }

  if (Array.isArray(value) || isPlainObject(value)) {
    invalid(`Segment rule ${operator} values must be scalars`);
  }
  if (
    operator === "contains" ||
    operator === "starts_with" ||
    operator === "ends_with"
  ) {
    if (typeof value !== "string" || value.trim().length === 0) {
      invalid(`Segment metafield ${operator} requires a text value`);
    }
    if (value.trim().length > MAX_TEXT_VALUE_LENGTH) {
      invalid(
        `Segment metafield ${operator} values must be at most ${MAX_TEXT_VALUE_LENGTH} characters`
      );
    }
    return;
  }
  if (operator === "within_last_days") {
    if (daysValue(value) === null) {
      invalid("Segment within_last_days values must be integers from 0 to 3650");
    }
    return;
  }
  if (
    operator === "gt" ||
    operator === "gte" ||
    operator === "lt" ||
    operator === "lte"
  ) {
    if (numericRuleValue(value) === null) {
      invalid("Segment metafield numeric comparisons require a finite number");
    }
    return;
  }
  if (operator === "before" || operator === "after") {
    if (dateRuleValue(value, "date_time") === null) {
      invalid("Segment metafield date comparisons require a valid date");
    }
    return;
  }
  if (!isMetafieldScalar(value)) {
    invalid("Segment metafield values must be scalar strings, numbers or booleans");
  }
}

function isMetafieldScalar(value: unknown): boolean {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed.length <= MAX_TEXT_VALUE_LENGTH;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  return typeof value === "boolean";
}

function normalizeScalar(
  kind: FieldKind,
  operator: SegmentOperator,
  value: unknown
): string | number | Date {
  switch (kind) {
    case "text":
      return normalizeTextValue(value);
    case "country":
      return normalizeCountryValue(value);
    case "number":
      return normalizeNumberValue(value);
    case "timestamp":
      return operator === "within_last_days"
        ? normalizeDaysValue(value)
        : normalizeTimestampValue(value);
    case "groups":
      return normalizeGroupValue(value);
    case "metafield":
      return normalizeTextValue(value);
  }
}

function normalizeTextValue(value: unknown): string {
  if (typeof value !== "string") {
    invalid("Segment text values must be strings");
  }
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0) {
    invalid("Segment text values must not be empty");
  }
  if (normalized.length > MAX_TEXT_VALUE_LENGTH) {
    invalid(
      `Segment text values must be at most ${MAX_TEXT_VALUE_LENGTH} characters`
    );
  }
  return normalized;
}

function normalizeCountryValue(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z]{2}$/i.test(value.trim())) {
    invalid("Segment country values must be two-letter country codes");
  }
  return value.trim().toUpperCase();
}

function normalizeNumberValue(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    invalid("Segment number values must be finite numbers");
  }
  if (!Number.isInteger(value)) {
    invalid("Segment number values must be integers");
  }
  if (value < 0) {
    invalid("Segment number values cannot be negative");
  }
  return value;
}

function normalizeTimestampValue(value: unknown): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      invalid("Segment timestamp values must be valid dates");
    }
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      invalid("Segment timestamp values must be valid dates");
    }
    return parsed;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) {
      invalid("Segment timestamp values must be valid dates");
    }
    const parsed = /^\d+$/.test(trimmed)
      ? new Date(Number(trimmed))
      : new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      invalid("Segment timestamp values must be valid ISO dates");
    }
    return parsed;
  }
  invalid("Segment timestamp values must be ISO dates or epoch milliseconds");
}

function normalizeDaysValue(value: unknown): number {
  const days = daysValue(value);
  if (days === null) {
    invalid("Segment within_last_days values must be integers from 0 to 3650");
  }
  return days;
}

function daysValue(value: unknown): number | null {
  let numeric: number;
  if (typeof value === "number") {
    numeric = value;
  } else if (typeof value === "string" && value.trim() !== "") {
    numeric = Number(value.trim());
  } else {
    return null;
  }
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > 3650) {
    return null;
  }
  return numeric;
}

function normalizeGroupValue(value: unknown): string {
  if (typeof value !== "string") {
    invalid("Segment group id values must be strings");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 128) {
    invalid("Segment group id values must be 1 to 128 characters");
  }
  return trimmed;
}

function numericRuleValue(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function booleanRuleValue(value: unknown): 0 | 1 | null {
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return 1;
    if (normalized === "false") return 0;
  }
  return null;
}

function metafieldTextValue(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > MAX_TEXT_VALUE_LENGTH) {
    return null;
  }
  return normalized;
}

function dateRuleValue(
  value: unknown,
  kind: "date" | "date_time"
): string | null {
  let parsed: Date;
  if (value instanceof Date) {
    parsed = value;
  } else if (typeof value === "number" && Number.isFinite(value)) {
    parsed = new Date(value);
  } else if (typeof value === "string" && value.trim() !== "") {
    parsed = new Date(value.trim());
  } else {
    return null;
  }
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return kind === "date"
    ? parsed.toISOString().slice(0, 10)
    : parsed.toISOString();
}

/**
 * Compiles a rule tree into a parameterized SQL expression. The result
 * already constrains `customer.store_id`; callers still join customer_stats
 * with {@link customerStatsJoinCondition} so statistics fields resolve.
 */
export function compileSegmentRules(
  storeId: string,
  rules: SegmentRules
): SQL {
  if (typeof storeId !== "string" || storeId.length === 0) {
    invalid("Segment store id is required");
  }
  validateSegmentRules(rules);

  return and(eq(customer.storeId, storeId), buildGroup(rules)) as SQL;
}

function buildGroup(group: SegmentRuleGroup): SQL {
  const parts = group.conditions.map((entry) =>
    isGroupEntry(entry) ? buildGroup(entry) : buildCondition(entry)
  );
  const combined = group.match === "all" ? and(...parts) : or(...parts);
  if (!combined) {
    invalid("Segment rule groups must contain at least one condition");
  }
  return combined;
}

function isGroupEntry(
  entry: SegmentRuleCondition | SegmentRuleGroup
): entry is SegmentRuleGroup {
  return "conditions" in entry;
}

function buildCondition(condition: SegmentRuleCondition): SQL {
  const definition = resolveFieldDefinition(condition.field);
  if (!definition) {
    invalid(`Unsupported segment rule field: ${condition.field}`);
  }
  const operator = condition.operator as SegmentOperator;

  switch (definition.kind) {
    case "text":
      return buildTextCondition(
        definition.expression as FieldExpression,
        operator,
        condition.value
      );
    case "country":
      return buildCountryCondition(operator, condition.value);
    case "number":
      return buildNumberCondition(definition, operator, condition.value);
    case "timestamp":
      return buildTimestampCondition(definition, operator, condition.value);
    case "groups":
      return buildGroupCondition(operator, condition.value);
    case "metafield":
      return buildMetafieldCondition(
        definition.metafield!,
        operator,
        condition.value
      );
  }
}

function buildTextCondition(
  expression: FieldExpression,
  operator: SegmentOperator,
  value: unknown
): SQL {
  if (operator === "exists") {
    return sql`${expression} is not null and ${expression} <> ''`;
  }
  if (
    operator === "contains" ||
    operator === "starts_with" ||
    operator === "ends_with"
  ) {
    return buildTextMatch(expression, operator, normalizeTextValue(value));
  }
  if (operator === "in" || operator === "nin") {
    const values = (value as unknown[]).map((entry) =>
      normalizeTextValue(entry)
    );
    return jsonListCondition(expression, values, operator === "in");
  }
  return compare(operator, expression, normalizeTextValue(value));
}

function buildTextMatch(
  expression: SQL | SQLiteColumn,
  operator: "contains" | "starts_with" | "ends_with",
  normalized: string
): SQL {
  if (operator === "contains") {
    return sql`instr(${expression}, ${normalized}) > 0`;
  }
  if (operator === "starts_with") {
    return sql`substr(${expression}, 1, ${normalized.length}) = ${normalized}`;
  }
  return sql`length(${expression}) >= ${normalized.length} and substr(${expression}, ${-normalized.length}) = ${normalized}`;
}

/**
 * Binds a list as one JSON parameter and expands it with json_each. This
 * keeps a 100-value in/nin list to a single bound parameter, well below
 * D1's 100-parameter statement limit.
 */
function jsonListCondition(
  expression: FieldExpression | SQL,
  values: readonly (string | number)[],
  positive: boolean
): SQL {
  const json = JSON.stringify(values);
  return positive
    ? sql`${expression} in (select value from json_each(${json}))`
    : sql`${expression} not in (select value from json_each(${json}))`;
}

function buildNumberCondition(
  definition: FieldDefinition,
  operator: SegmentOperator,
  value: unknown
): SQL {
  const expression = definition.expression as FieldExpression;
  if (operator === "in" || operator === "nin") {
    const values = (value as unknown[]).map((entry) =>
      normalizeNumberValue(entry)
    );
    return jsonListCondition(expression, values, operator === "in");
  }
  return compare(operator, expression, normalizeNumberValue(value));
}

function buildTimestampCondition(
  definition: FieldDefinition,
  operator: SegmentOperator,
  value: unknown
): SQL {
  const expression = definition.expression as FieldExpression;
  if (operator === "exists") {
    return sql`${expression} is not null`;
  }
  if (operator === "within_last_days") {
    const days = normalizeDaysValue(value);
    return gte(expression as never, new Date(Date.now() - days * DAY_MS));
  }
  if (operator === "in" || operator === "nin") {
    const values = (value as unknown[]).map((entry) =>
      normalizeTimestampValue(entry).getTime()
    );
    return jsonListCondition(expression, values, operator === "in");
  }
  const mapped =
    operator === "before" ? "lt" : operator === "after" ? "gt" : operator;
  return compare(
    mapped as SegmentOperator,
    expression,
    normalizeTimestampValue(value) as never
  );
}

/**
 * Customer country uses the default address. We prefer the active default
 * shipping address and fall back to the active default billing address when
 * no default shipping address exists (unique partial indexes keep both
 * deterministic). The address is part of an EXISTS subquery so it can never
 * amplify customer rows.
 */
function buildCountryCondition(
  operator: SegmentOperator,
  value: unknown
): SQL {
  const positive = operator === "eq" || operator === "in";
  if (!positive && operator !== "ne" && operator !== "nin") {
    invalid(`Unsupported segment country operator: ${operator}`);
  }

  // Storefront account writes can persist lowercase country codes, so rule
  // values (already uppercased) compare against upper(trim(stored value)).
  const countryExpression = sql`upper(trim(${customerAddress.countryCode}))`;
  const inner =
    operator === "eq" || operator === "ne"
      ? eq(countryExpression, normalizeCountryValue(value))
      : jsonListCondition(
          countryExpression,
          (value as unknown[]).map((entry) => normalizeCountryValue(entry)),
          true
        );

  const hasDefaultShipping = sql`exists (select 1 from ${customerAddress} where ${and(
    eq(customerAddress.storeId, customer.storeId),
    eq(customerAddress.customerId, customer.id),
    isNull(customerAddress.deletedAt),
    sql`${customerAddress.isDefaultShipping} = 1`
  )!})`;
  const isDefaultAddress = sql`(${customerAddress.isDefaultShipping} = 1 or (${customerAddress.isDefaultBilling} = 1 and not ${hasDefaultShipping}))`;

  const subquery = sql`select 1 from ${customerAddress} where ${and(
    eq(customerAddress.storeId, customer.storeId),
    eq(customerAddress.customerId, customer.id),
    isNull(customerAddress.deletedAt),
    isDefaultAddress,
    inner
  )!}`;

  return positive
    ? sql`exists (${subquery})`
    : sql`not exists (${subquery})`;
}

function buildGroupCondition(
  operator: SegmentOperator,
  value: unknown
): SQL {
  const positive = operator === "eq" || operator === "in";
  if (!positive && operator !== "ne" && operator !== "nin") {
    invalid(`Unsupported segment group operator: ${operator}`);
  }

  const inner =
    operator === "eq" || operator === "ne"
      ? eq(customerGroupCustomer.customerGroupId, normalizeGroupValue(value))
      : jsonListCondition(
          customerGroupCustomer.customerGroupId,
          (value as unknown[]).map((entry) => normalizeGroupValue(entry)),
          true
        );

  const subquery = sql`select 1 from ${customerGroupCustomer} inner join ${customerGroup} on ${eq(
    customerGroup.id,
    customerGroupCustomer.customerGroupId
  )} where ${and(
    eq(customerGroupCustomer.storeId, customer.storeId),
    eq(customerGroupCustomer.customerId, customer.id),
    eq(customerGroup.storeId, customer.storeId),
    isNull(customerGroup.deletedAt),
    inner
  )!}`;

  return positive
    ? sql`exists (${subquery})`
    : sql`not exists (${subquery})`;
}

// ---------------------------------------------------------------------------
// Metafields
// ---------------------------------------------------------------------------

function buildMetafieldCondition(
  identifier: { namespace: string; key: string },
  operator: SegmentOperator,
  value: unknown
): SQL {
  const rawValue = sql`json_extract(${metafield.value}, '$')`;
  const base = and(
    eq(metafield.storeId, customer.storeId),
    eq(metafield.ownerType, "customer"),
    eq(metafield.ownerId, customer.id),
    isNull(metafield.deletedAt),
    eq(metafieldDefinition.storeId, customer.storeId),
    eq(metafieldDefinition.ownerType, "customer"),
    eq(metafieldDefinition.namespace, identifier.namespace),
    eq(metafieldDefinition.key, identifier.key),
    isNull(metafieldDefinition.deletedAt)
  )!;

  const predicate =
    operator === "exists"
      ? and(
          sql`${rawValue} is not null`,
          sql`(${metafieldDefinition.type} not like 'list.%' or json_array_length(${rawValue}) > 0)`
        )!
      : buildMetafieldValuePredicate(rawValue, operator, value);

  const where = and(base, predicate)!;
  return sql`exists (select 1 from ${metafield} inner join ${metafieldDefinition} on ${eq(
    metafield.definitionId,
    metafieldDefinition.id
  )} where ${where})`;
}

function buildMetafieldValuePredicate(
  rawValue: SQL,
  operator: SegmentOperator,
  value: unknown
): SQL {
  const branches: SQL[] = [];

  const numericOperator = [
    "eq",
    "ne",
    "gt",
    "gte",
    "lt",
    "lte",
    "in",
    "nin",
  ].includes(operator);
  const equalityOperator = ["eq", "ne", "in", "nin"].includes(operator);
  const rangeOperator = [
    "eq",
    "ne",
    "gt",
    "gte",
    "lt",
    "lte",
    "before",
    "after",
    "in",
    "nin",
    "within_last_days",
  ].includes(operator);
  const textOperator = [
    "eq",
    "ne",
    "in",
    "nin",
    "contains",
    "starts_with",
    "ends_with",
  ].includes(operator);

  if (numericOperator) {
    branches.push(
      and(
        sql`${metafieldDefinition.type} in ('integer', 'decimal')`,
        buildMetafieldNumericPredicate(
          sql`cast(${rawValue} as numeric)`,
          operator,
          value
        )
      )!
    );
  }
  if (equalityOperator) {
    branches.push(
      and(
        sql`${metafieldDefinition.type} = 'boolean'`,
        buildMetafieldBooleanPredicate(rawValue, operator, value)
      )!
    );
  }
  if (rangeOperator) {
    branches.push(
      and(
        sql`${metafieldDefinition.type} = 'date'`,
        buildMetafieldDatePredicate(rawValue, "date", operator, value)
      )!,
      and(
        sql`${metafieldDefinition.type} = 'date_time'`,
        buildMetafieldDatePredicate(rawValue, "date_time", operator, value)
      )!
    );
  }
  if (textOperator) {
    const textExpression = sql`lower(trim(cast(${rawValue} as text)))`;
    branches.push(
      and(
        sql`${metafieldDefinition.type} in ('single_line_text', 'multi_line_text', 'url')`,
        buildMetafieldTextPredicate(textExpression, operator, value)
      )!
    );
    branches.push(
      and(
        sql`${metafieldDefinition.type} = 'list.single_line_text'`,
        sql`json_type(${rawValue}) = 'array'`,
        buildMetafieldListTextPredicate(rawValue, operator, value)
      )!
    );
  }
  if (numericOperator) {
    branches.push(
      and(
        sql`${metafieldDefinition.type} in ('list.integer', 'list.decimal')`,
        sql`json_type(${rawValue}) = 'array'`,
        buildMetafieldListNumericPredicate(rawValue, operator, value)
      )!
    );
  }

  return branches.length > 0 ? or(...branches)! : sql`0`;
}

function buildMetafieldNumericPredicate(
  expression: SQL,
  operator: SegmentOperator,
  value: unknown
): SQL {
  if (operator === "in" || operator === "nin") {
    const values = (value as unknown[]).map((entry) =>
      numericRuleValue(entry)
    );
    if (values.some((entry) => entry === null)) {
      return sql`0`;
    }
    return jsonListCondition(
      expression,
      values as number[],
      operator === "in"
    );
  }
  if (
    operator === "eq" ||
    operator === "ne" ||
    operator === "gt" ||
    operator === "gte" ||
    operator === "lt" ||
    operator === "lte"
  ) {
    const numeric = numericRuleValue(value);
    if (numeric === null) {
      return sql`0`;
    }
    return scalarSqlComparison(expression, operator, numeric);
  }
  return sql`0`;
}

function buildMetafieldBooleanPredicate(
  rawValue: SQL,
  operator: SegmentOperator,
  value: unknown
): SQL {
  if (operator === "in" || operator === "nin") {
    const values = (value as unknown[]).map((entry) =>
      booleanRuleValue(entry)
    );
    if (values.some((entry) => entry === null)) {
      return sql`0`;
    }
    return jsonListCondition(
      rawValue,
      values as number[],
      operator === "in"
    );
  }
  if (operator === "eq" || operator === "ne") {
    const boolean = booleanRuleValue(value);
    if (boolean === null) {
      return sql`0`;
    }
    return scalarSqlComparison(rawValue, operator, boolean);
  }
  return sql`0`;
}

function buildMetafieldDatePredicate(
  rawValue: SQL,
  kind: "date" | "date_time",
  operator: SegmentOperator,
  value: unknown
): SQL {
  if (operator === "within_last_days") {
    const days = daysValue(value);
    if (days === null) {
      return sql`0`;
    }
    const cutoff = new Date(Date.now() - days * DAY_MS);
    const boundary =
      kind === "date"
        ? cutoff.toISOString().slice(0, 10)
        : cutoff.toISOString();
    return sql`${rawValue} >= ${boundary}`;
  }
  if (operator === "in" || operator === "nin") {
    const values = (value as unknown[]).map((entry) =>
      dateRuleValue(entry, kind)
    );
    if (values.some((entry) => entry === null)) {
      return sql`0`;
    }
    return jsonListCondition(
      rawValue,
      values as string[],
      operator === "in"
    );
  }
  if (
    operator === "eq" ||
    operator === "ne" ||
    operator === "gt" ||
    operator === "gte" ||
    operator === "lt" ||
    operator === "lte" ||
    operator === "before" ||
    operator === "after"
  ) {
    const normalized = dateRuleValue(value, kind);
    if (normalized === null) {
      return sql`0`;
    }
    return scalarSqlComparison(rawValue, operator, normalized);
  }
  return sql`0`;
}

function buildMetafieldTextPredicate(
  expression: SQL,
  operator: SegmentOperator,
  value: unknown
): SQL {
  if (
    operator === "contains" ||
    operator === "starts_with" ||
    operator === "ends_with"
  ) {
    const text = metafieldTextValue(value);
    if (text === null) {
      return sql`0`;
    }
    return buildTextMatch(expression, operator, text);
  }
  if (operator === "in" || operator === "nin") {
    const values = (value as unknown[]).map((entry) =>
      metafieldTextValue(entry)
    );
    if (values.some((entry) => entry === null)) {
      return sql`0`;
    }
    return jsonListCondition(
      expression,
      values as string[],
      operator === "in"
    );
  }
  if (operator === "eq" || operator === "ne") {
    const text = metafieldTextValue(value);
    if (text === null) {
      return sql`0`;
    }
    return scalarSqlComparison(expression, operator, text);
  }
  return sql`0`;
}

function buildMetafieldListTextElementPredicate(
  element: SQL,
  operator: SegmentOperator,
  value: unknown
): SQL | null {
  if (
    operator === "contains" ||
    operator === "starts_with" ||
    operator === "ends_with"
  ) {
    const text = metafieldTextValue(value);
    return text === null ? null : buildTextMatch(element, operator, text);
  }
  if (operator === "eq" || operator === "ne") {
    const text = metafieldTextValue(value);
    return text === null ? null : scalarSqlComparison(element, "eq", text);
  }
  return null;
}

function buildMetafieldListTextPredicate(
  rawValue: SQL,
  operator: SegmentOperator,
  value: unknown
): SQL {
  const element = sql`lower(trim(cast(je.value as text)))`;
  if (operator === "in" || operator === "nin") {
    const values = (value as unknown[]).map((entry) =>
      metafieldTextValue(entry)
    );
    if (values.some((entry) => entry === null)) {
      return sql`0`;
    }
    const match = jsonListCondition(element, values as string[], true);
    return operator === "in"
      ? existsJsonEach(rawValue, match)
      : sql`not ${existsJsonEach(rawValue, match)}`;
  }
  if (operator === "ne") {
    const predicate = buildMetafieldListTextElementPredicate(
      element,
      "eq",
      value
    );
    if (!predicate) {
      return sql`0`;
    }
    return sql`not ${existsJsonEach(rawValue, predicate)}`;
  }
  const predicate = buildMetafieldListTextElementPredicate(
    element,
    operator,
    value
  );
  if (!predicate) {
    return sql`0`;
  }
  return existsJsonEach(rawValue, predicate);
}

function buildMetafieldListNumericPredicate(
  rawValue: SQL,
  operator: SegmentOperator,
  value: unknown
): SQL {
  const element = sql`je.value`;
  if (operator === "in" || operator === "nin") {
    const values = (value as unknown[]).map((entry) =>
      numericRuleValue(entry)
    );
    if (values.some((entry) => entry === null)) {
      return sql`0`;
    }
    const match = jsonListCondition(element, values as number[], true);
    return operator === "in"
      ? existsJsonEach(rawValue, match)
      : sql`not ${existsJsonEach(rawValue, match)}`;
  }
  if (
    operator === "eq" ||
    operator === "ne" ||
    operator === "gt" ||
    operator === "gte" ||
    operator === "lt" ||
    operator === "lte"
  ) {
    const numeric = numericRuleValue(value);
    if (numeric === null) {
      return sql`0`;
    }
    const match = scalarSqlComparison(element, operator, numeric);
    if (operator === "ne") {
      return sql`not ${existsJsonEach(rawValue, match)}`;
    }
    return existsJsonEach(rawValue, match);
  }
  return sql`0`;
}

function existsJsonEach(rawValue: SQL, predicate: SQL): SQL {
  return sql`exists (select 1 from json_each(${rawValue}) as je where ${predicate})`;
}

function scalarSqlComparison(
  expression: SQL,
  operator: SegmentOperator,
  value: string | number
): SQL {
  switch (operator) {
    case "eq":
      return sql`${expression} = ${value}`;
    case "ne":
      return sql`${expression} <> ${value}`;
    case "gt":
    case "after":
      return sql`${expression} > ${value}`;
    case "gte":
      return sql`${expression} >= ${value}`;
    case "lt":
    case "before":
      return sql`${expression} < ${value}`;
    case "lte":
      return sql`${expression} <= ${value}`;
    default:
      invalid(`Unsupported segment rule operator: ${operator}`);
  }
}

/**
 * Scalar comparisons follow SQL NULL semantics: `ne` on a nullable column
 * (a customer without email or stats) is false, not true. Country and group
 * negation are different by design: they compile to NOT EXISTS over the
 * default address / membership, so a customer with no matching default
 * address or membership satisfies ne/nin. Metafield negation still proves a
 * definition and value exist before comparing, so missing or deleted
 * metafields never match a negative rule.
 */
function compare(
  operator: SegmentOperator,
  expression: FieldExpression,
  value: string | number | Date
): SQL {
  switch (operator) {
    case "eq":
      return eq(expression as never, value);
    case "ne":
      return ne(expression as never, value);
    case "gt":
      return gt(expression as never, value);
    case "gte":
      return gte(expression as never, value);
    case "lt":
      return lt(expression as never, value);
    case "lte":
      return lte(expression as never, value);
    default:
      invalid(`Unsupported segment rule operator: ${operator}`);
  }
}
