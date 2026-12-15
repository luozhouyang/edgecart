/**
 * Typed metafield values and validation.
 *
 * Values are stored as JSON in D1 and validated against the definition's
 * declared type plus optional per-type validation rules. Validation is pure
 * and shared by the sales services, admin API and tests.
 */

export const METAFIELD_TYPES = [
  "single_line_text",
  "multi_line_text",
  "integer",
  "decimal",
  "boolean",
  "date",
  "date_time",
  "url",
  "json",
  "list.single_line_text",
  "list.integer",
  "list.decimal",
] as const;

export type MetafieldType = (typeof METAFIELD_TYPES)[number];

export const METAFIELD_OWNER_TYPES = [
  "product",
  "product_variant",
  "collection",
  "category",
  "customer",
  "order",
  "store",
] as const;

export type MetafieldOwnerType = (typeof METAFIELD_OWNER_TYPES)[number];

export const METAFIELD_STOREFRONT_VISIBILITIES = ["none", "public"] as const;

export interface MetafieldValidations {
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  minItems?: number;
  maxItems?: number;
  regex?: string;
  choices?: string[];
}

export type MetafieldJsonValue =
  | string
  | number
  | boolean
  | null
  | MetafieldJsonValue[]
  | { [key: string]: MetafieldJsonValue };

export type MetafieldValue =
  | string
  | number
  | boolean
  | null
  | MetafieldJsonValue[]
  | { [key: string]: MetafieldJsonValue };

export type MetafieldValidationResult =
  | { ok: true; value: unknown }
  | { ok: false; message: string };

/** Maximum serialized size for a single metafield value (JSON and all types). */
export const MAX_METAFIELD_VALUE_BYTES = 16 * 1024;

/** Maximum serialized JSON payload size for a single metafield value. */
export const MAX_METAFIELD_JSON_BYTES = MAX_METAFIELD_VALUE_BYTES;

/** Maximum total serialized metafield value size for one owner. */
export const MAX_METAFIELD_OWNER_BYTES = 64 * 1024;

/** Maximum nesting depth accepted for JSON metafield values. */
export const MAX_METAFIELD_JSON_DEPTH = 32;

/** Definition identifier format/length limits from the Phase 4 spec. */
export const METAFIELD_IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
export const MAX_METAFIELD_NAMESPACE_LENGTH = 32;
export const MAX_METAFIELD_KEY_LENGTH = 32;
export const MAX_METAFIELD_NAME_LENGTH = 100;
export const MAX_METAFIELD_DESCRIPTION_LENGTH = 500;

/** Validation configuration bounds. */
export const MAX_METAFIELD_CHOICES = 100;
export const MAX_METAFIELD_CHOICE_LENGTH = 100;
export const MAX_METAFIELD_VALIDATIONS_BYTES = 16 * 1024;
export const MAX_METAFIELD_LIST_ITEMS = 1000;

/** Owner types whose metafields may be marked public for storefront reads. */
export const METAFIELD_PUBLIC_OWNER_TYPES = [
  "product",
  "product_variant",
  "collection",
  "category",
] as const;

export type MetafieldPublicOwnerType =
  (typeof METAFIELD_PUBLIC_OWNER_TYPES)[number];

export function isMetafieldPublicOwnerType(
  ownerType: MetafieldOwnerType
): ownerType is MetafieldPublicOwnerType {
  return (METAFIELD_PUBLIC_OWNER_TYPES as readonly string[]).includes(
    ownerType
  );
}

/** Serialized JSON byte size of a metafield value; Infinity if unserializable. */
export function serializedMetafieldValueBytes(value: unknown): number {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
  if (serialized === undefined) {
    return Number.POSITIVE_INFINITY;
  }
  return new TextEncoder().encode(serialized).byteLength;
}

const ISO_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

/**
 * Parses a strict ISO 8601 date-time string with timezone.
 * Returns null when the format or calendar parts are invalid.
 */
function parseIsoDateTime(value: string): Date | null {
  const match = ISO_DATE_TIME_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const offsetPart = match[8];
  if (!isValidCalendarDate(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (offsetPart !== "Z") {
    const offsetHours = Number(offsetPart.slice(1, 3));
    const offsetMinutes = Number(offsetPart.slice(4, 6));
    if (offsetHours > 23 || offsetMinutes > 59) return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed) : null;
}

function isListType(type: MetafieldType): boolean {
  return type.startsWith("list.");
}

function isMetafieldType(value: unknown): value is MetafieldType {
  return (
    typeof value === "string" &&
    (METAFIELD_TYPES as readonly string[]).includes(value)
  );
}

/**
 * Canonicalizes a value for a metafield type without throwing.
 *
 * This only trims/normalizes representations of otherwise-valid values;
 * type checks happen in `validateMetafieldValue`.
 */
export function normalizeMetafieldValue(
  type: MetafieldType,
  value: unknown
): unknown {
  if (isListType(type)) {
    if (!Array.isArray(value)) return value;
    const base = type.slice(5) as MetafieldType;
    return value.map((entry) => normalizeMetafieldValue(base, entry));
  }

  if (typeof value !== "string") return value;

  switch (type) {
    case "single_line_text":
      return value.replace(/[\r\n]+/g, " ").trim();
    case "multi_line_text":
      return value.replace(/\r\n?/g, "\n");
    case "date":
    case "url":
      return value.trim();
    case "date_time": {
      const trimmed = value.trim();
      const parsed = parseIsoDateTime(trimmed);
      return parsed ? parsed.toISOString() : trimmed;
    }
    default:
      return value;
  }
}

function fail(message: string): MetafieldValidationResult {
  return { ok: false, message };
}

function ok(value: unknown): MetafieldValidationResult {
  return { ok: true, value };
}

function validateText(
  type: "single_line_text" | "multi_line_text",
  validations: MetafieldValidations,
  value: unknown
): MetafieldValidationResult {
  if (typeof value !== "string") {
    return fail("value must be a string");
  }
  if (type === "single_line_text" && /[\r\n]/.test(value)) {
    return fail("value must be a single line");
  }
  if (
    validations.minLength !== undefined &&
    value.length < validations.minLength
  ) {
    return fail(
      `value must be at least ${validations.minLength} characters`
    );
  }
  if (
    validations.maxLength !== undefined &&
    value.length > validations.maxLength
  ) {
    return fail(
      `value must be at most ${validations.maxLength} characters`
    );
  }
  if (
    Array.isArray(validations.choices) &&
    validations.choices.length > 0 &&
    !validations.choices.includes(value)
  ) {
    return fail("value is not an allowed choice");
  }
  if (validations.regex) {
    let pattern: RegExp;
    try {
      pattern = new RegExp(validations.regex);
    } catch {
      return fail("invalid regex validation");
    }
    if (!pattern.test(value)) {
      return fail("value does not match the required pattern");
    }
  }
  return ok(value);
}

function validateNumber(
  kind: "integer" | "decimal",
  validations: MetafieldValidations,
  value: unknown
): MetafieldValidationResult {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fail(
      kind === "integer"
        ? "value must be an integer"
        : "value must be a finite number"
    );
  }
  if (kind === "integer" && !Number.isSafeInteger(value)) {
    return fail("value must be a safe integer");
  }
  if (validations.min !== undefined && value < validations.min) {
    return fail(`value must be at least ${validations.min}`);
  }
  if (validations.max !== undefined && value > validations.max) {
    return fail(`value must be at most ${validations.max}`);
  }
  return ok(value);
}

function validateDate(value: unknown): MetafieldValidationResult {
  if (typeof value !== "string") {
    return fail("value must be a date string (YYYY-MM-DD)");
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return fail("value must be a date string (YYYY-MM-DD)");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) {
    return fail("value is not a valid calendar date");
  }
  return ok(value);
}

function validateDateTime(value: unknown): MetafieldValidationResult {
  if (typeof value !== "string") {
    return fail("value must be an ISO 8601 date-time string");
  }
  if (!parseIsoDateTime(value)) {
    return fail("value must be a valid ISO 8601 date-time string");
  }
  return ok(value);
}

function validateUrl(value: unknown): MetafieldValidationResult {
  if (typeof value !== "string") {
    return fail("value must be a URL string");
  }
  if (value.length === 0 || /\s/.test(value)) {
    return fail("value must be a valid URL");
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return fail("value must be a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return fail("URL must use http or https");
  }
  return ok(value);
}

function validateJsonValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object>
): MetafieldValidationResult {
  if (depth > MAX_METAFIELD_JSON_DEPTH) {
    return fail(`JSON value exceeds maximum depth of ${MAX_METAFIELD_JSON_DEPTH}`);
  }
  if (value === null) return ok(value);
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return ok(value);
  if (kind === "number") {
    if (!Number.isFinite(value)) {
      return fail("JSON value contains a non-finite number");
    }
    return ok(value);
  }
  if (kind !== "object") {
    return fail("value must be JSON-serializable");
  }
  const object = value as object;
  if (seen.has(object)) {
    return fail("JSON value must not contain circular references");
  }
  seen.add(object);
  try {
    if (Array.isArray(object)) {
      for (const entry of object) {
        if (entry === undefined) {
          return fail("JSON value must be JSON-serializable");
        }
        const checked = validateJsonValue(entry, depth + 1, seen);
        if (!checked.ok) return checked;
      }
      return ok(value);
    }
    const prototype = Object.getPrototypeOf(object);
    if (prototype !== Object.prototype && prototype !== null) {
      return fail("value must be a plain JSON object");
    }
    for (const entry of Object.values(object)) {
      if (entry === undefined) {
        return fail("JSON value must be JSON-serializable");
      }
      const checked = validateJsonValue(entry, depth + 1, seen);
      if (!checked.ok) return checked;
    }
    return ok(value);
  } finally {
    seen.delete(object);
  }
}

function validateJson(value: unknown): MetafieldValidationResult {
  const structural = validateJsonValue(value, 0, new WeakSet());
  if (!structural.ok) return structural;
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return fail("value must be JSON-serializable");
  }
  if (serialized === undefined) {
    return fail("value must be JSON-serializable");
  }
  const bytes = new TextEncoder().encode(serialized).byteLength;
  if (bytes > MAX_METAFIELD_JSON_BYTES) {
    return fail(
      `JSON value exceeds maximum size of ${MAX_METAFIELD_JSON_BYTES} bytes`
    );
  }
  return ok(value);
}

function enforceValueSize(
  result: MetafieldValidationResult
): MetafieldValidationResult {
  if (!result.ok) return result;
  if (serializedMetafieldValueBytes(result.value) > MAX_METAFIELD_VALUE_BYTES) {
    return fail(
      `value exceeds maximum size of ${MAX_METAFIELD_VALUE_BYTES} bytes`
    );
  }
  return result;
}

function validateSingle(
  type: MetafieldType,
  validations: MetafieldValidations,
  value: unknown
): MetafieldValidationResult {
  switch (type) {
    case "single_line_text":
    case "multi_line_text":
      return validateText(type, validations, value);
    case "integer":
    case "decimal":
      return validateNumber(type, validations, value);
    case "boolean":
      return typeof value === "boolean"
        ? ok(value)
        : fail("value must be a boolean");
    case "date":
      return validateDate(value);
    case "date_time":
      return validateDateTime(value);
    case "url":
      return validateUrl(value);
    case "json":
      return validateJson(value);
    default:
      return fail(`unsupported metafield type: ${String(type)}`);
  }
}

/**
 * Validates and normalizes a metafield value for its declared type.
 *
 * Returns `{ ok: true, value }` with the normalized value, or
 * `{ ok: false, message }` describing the first validation failure.
 */
export function validateMetafieldValue(
  type: MetafieldType,
  validations: MetafieldValidations | null | undefined,
  value: unknown
): MetafieldValidationResult {
  if (!isMetafieldType(type)) {
    return fail(`unsupported metafield type: ${String(type)}`);
  }
  const rules = validations ?? {};

  if (isListType(type)) {
    if (!Array.isArray(value)) {
      return fail("value must be an array");
    }
    if (rules.minItems !== undefined && value.length < rules.minItems) {
      return fail(`value must contain at least ${rules.minItems} items`);
    }
    if (rules.maxItems !== undefined && value.length > rules.maxItems) {
      return fail(`value must contain at most ${rules.maxItems} items`);
    }
    const base = type.slice(5) as MetafieldType;
    const normalized: unknown[] = [];
    for (const entry of value) {
      const normalizedEntry = normalizeMetafieldValue(base, entry);
      const checked = validateSingle(base, rules, normalizedEntry);
      if (!checked.ok) return checked;
      normalized.push(normalizedEntry);
    }
    return enforceValueSize(ok(normalized));
  }

  const normalized = normalizeMetafieldValue(type, value);
  return enforceValueSize(validateSingle(type, rules, normalized));
}
