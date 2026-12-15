import type {
  CustomerSegmentRuleField,
  CustomerSegmentRuleOperator,
} from "@edgecart/contract";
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
 * fields and operators listed here are allowed; anything else fails closed
 * instead of falling back to raw SQL.
 */

export const SEGMENT_RULE_MAX_DEPTH = 5;
export const SEGMENT_RULE_MAX_IN_VALUES = 100;
/**
 * Bound-parameter budget. Every leaf binds one value (in/nin lists bind a
 * single JSON parameter), and fixed query parameters add at most three more,
 * staying below D1's 100-parameter limit.
 */
export const SEGMENT_RULE_MAX_CONDITIONS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TEXT_VALUE_LENGTH = 320;

type SegmentOperator = CustomerSegmentRuleOperator;

export const SEGMENT_RULE_FIELDS: readonly CustomerSegmentRuleField[] = [
  "customer.email",
  "customer.email_domain",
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
  "within_last_days",
];

type FieldKind = "text" | "country" | "number" | "timestamp" | "groups";

type FieldExpression = SQL | SQLiteColumn;

interface FieldDefinition {
  kind: FieldKind;
  /** Null for fields compiled to EXISTS subqueries. */
  expression: FieldExpression | null;
  operators: ReadonlySet<SegmentOperator>;
}

const TEXT_OPERATORS: ReadonlySet<SegmentOperator> = new Set([
  "eq",
  "ne",
  "in",
  "nin",
  "contains",
  "starts_with",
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
  "within_last_days",
]);
const GROUP_OPERATORS: ReadonlySet<SegmentOperator> = new Set([
  "eq",
  "ne",
  "in",
  "nin",
]);

const emailDomainExpression = sql`substr(${customer.email}, instr(${customer.email}, '@') + 1)`;

const FIELD_DEFINITIONS: Record<CustomerSegmentRuleField, FieldDefinition> = {
  "customer.email": {
    kind: "text",
    expression: customer.email,
    operators: TEXT_OPERATORS,
  },
  "customer.email_domain": {
    kind: "text",
    expression: emailDomainExpression,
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
  validateGroup(rules, 0, { conditions: 0 });
}

function validateGroup(
  group: Record<string, unknown>,
  depth: number,
  state: { conditions: number }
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
  state: { conditions: number }
): void {
  state.conditions += 1;
  if (state.conditions > SEGMENT_RULE_MAX_CONDITIONS) {
    invalid(
      `Segment rules must contain at most ${SEGMENT_RULE_MAX_CONDITIONS} conditions`
    );
  }
  const field = condition.field;
  if (typeof field !== "string" || !hasOwn(FIELD_DEFINITIONS, field)) {
    invalid(`Unsupported segment rule field: ${String(field)}`);
  }
  const definition = FIELD_DEFINITIONS[field as CustomerSegmentRuleField];
  const operator = condition.operator;
  if (
    typeof operator !== "string" ||
    !definition.operators.has(operator as SegmentOperator)
  ) {
    invalid(
      `Unsupported segment rule operator for ${field}: ${String(operator)}`
    );
  }
  if (!hasOwn(condition, "value")) {
    invalid("Segment rule condition is missing a value");
  }
  validateConditionValue(
    field as CustomerSegmentRuleField,
    operator as SegmentOperator,
    condition.value
  );
}

function validateConditionValue(
  field: CustomerSegmentRuleField,
  operator: SegmentOperator,
  value: unknown
): void {
  const definition = FIELD_DEFINITIONS[field];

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
      normalizeScalar(field, definition.kind, operator, entry);
    }
    return;
  }

  if (Array.isArray(value) || isPlainObject(value)) {
    invalid(`Segment rule ${operator} values must be scalars`);
  }
  normalizeScalar(field, definition.kind, operator, value);
}

function normalizeScalar(
  field: CustomerSegmentRuleField,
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
      return normalizeNumberValue(field, value);
    case "timestamp":
      return operator === "within_last_days"
        ? normalizeDaysValue(value)
        : normalizeTimestampValue(value);
    case "groups":
      return normalizeGroupValue(value);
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

function normalizeNumberValue(
  field: CustomerSegmentRuleField,
  value: unknown
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    invalid("Segment number values must be finite numbers");
  }
  if (!Number.isInteger(value)) {
    invalid("Segment number values must be integers");
  }
  if (value < 0) {
    invalid(`Segment field ${field} cannot be negative`);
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
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 3650
  ) {
    invalid("Segment within_last_days values must be integers from 0 to 3650");
  }
  return value;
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
  const field = condition.field as CustomerSegmentRuleField;
  const definition = FIELD_DEFINITIONS[field];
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
      return buildNumberCondition(field, definition, operator, condition.value);
    case "timestamp":
      return buildTimestampCondition(field, definition, operator, condition.value);
    case "groups":
      return buildGroupCondition(operator, condition.value);
  }
}

function buildTextCondition(
  expression: FieldExpression,
  operator: SegmentOperator,
  value: unknown
): SQL {
  if (operator === "contains") {
    const needle = normalizeTextValue(value);
    return sql`instr(${expression}, ${needle}) > 0`;
  }
  if (operator === "starts_with") {
    const prefix = normalizeTextValue(value);
    return sql`substr(${expression}, 1, ${prefix.length}) = ${prefix}`;
  }
  if (operator === "in" || operator === "nin") {
    const values = (value as unknown[]).map((entry) =>
      normalizeTextValue(entry)
    );
    return jsonListCondition(expression, values, operator === "in");
  }
  return compare(operator, expression, normalizeTextValue(value));
}

/**
 * Binds a list as one JSON parameter and expands it with json_each. This
 * keeps a 100-value in/nin list to a single bound parameter, well below
 * D1's 100-parameter statement limit.
 */
function jsonListCondition(
  expression: FieldExpression,
  values: readonly (string | number)[],
  positive: boolean
): SQL {
  const json = JSON.stringify(values);
  return positive
    ? sql`${expression} in (select value from json_each(${json}))`
    : sql`${expression} not in (select value from json_each(${json}))`;
}

function buildNumberCondition(
  field: CustomerSegmentRuleField,
  definition: FieldDefinition,
  operator: SegmentOperator,
  value: unknown
): SQL {
  const expression = definition.expression as FieldExpression;
  if (operator === "in" || operator === "nin") {
    const values = (value as unknown[]).map((entry) =>
      normalizeNumberValue(field, entry)
    );
    return jsonListCondition(expression, values, operator === "in");
  }
  return compare(operator, expression, normalizeNumberValue(field, value));
}

function buildTimestampCondition(
  field: CustomerSegmentRuleField,
  definition: FieldDefinition,
  operator: SegmentOperator,
  value: unknown
): SQL {
  const expression = definition.expression as FieldExpression;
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
  return compare(
    operator,
    expression,
    normalizeTimestampValue(value) as never
  );
}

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

  const subquery = sql`select 1 from ${customerAddress} where ${and(
    eq(customerAddress.storeId, customer.storeId),
    eq(customerAddress.customerId, customer.id),
    isNull(customerAddress.deletedAt),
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

/**
 * Scalar comparisons follow SQL NULL semantics: `ne` on a nullable column
 * (a customer without email or stats) is false, not true. Country and group
 * negation are different by design: they compile to NOT EXISTS, so a
 * customer with no matching address or membership satisfies ne/nin.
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
