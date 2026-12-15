import type {
  MetafieldDefinitionDTO,
  MetafieldDTO,
  MetafieldType,
  MetafieldValidations,
  MetafieldValue,
  UpsertMetafieldValueRequest,
} from "@edgecart/contract";

/**
 * Form state for metafield values.
 *
 * Every control is represented by a string so React inputs are controlled
 * uniformly: booleans use "true"/"false" and "" when unset, numbers and dates
 * keep the raw input text, JSON keeps its textarea source, and lists are
 * newline separated. Conversion happens only when building the upsert payload.
 */
export type MetafieldFormDraft = Record<string, string>;

export type MetafieldFormParseResult =
  | { ok: true; value: MetafieldValue }
  | { ok: false; message: string };

export interface MetafieldUpsertPlan {
  values: UpsertMetafieldValueRequest[];
  errors: Record<string, string>;
}

export type MetafieldDeletePlan =
  | { ok: true; definitionId: string; valueId: string }
  | { ok: false; message: string };

export interface MetafieldRemovalState {
  initialDraft: MetafieldFormDraft;
  draft: MetafieldFormDraft;
  dirty: boolean;
}

const LOCAL_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const ZONED_DATE_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function isListType(type: MetafieldType): boolean {
  return type.startsWith("list.");
}

function baseType(type: MetafieldType): MetafieldType {
  return (isListType(type) ? type.slice(5) : type) as MetafieldType;
}

function isValidCalendarDate(
  year: number,
  month: number,
  day: number
): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Converts a `datetime-local` input (or an already zoned ISO string) into an
 * ISO 8601 string with an explicit timezone. The admin API rejects
 * timezone-less date-time values.
 */
export function toTimezoneQualifiedIso(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const zonedMatch = ZONED_DATE_TIME_PATTERN.exec(trimmed);
  if (zonedMatch) {
    const year = Number(zonedMatch[1]);
    const month = Number(zonedMatch[2]);
    const day = Number(zonedMatch[3]);
    const hour = Number(zonedMatch[4]);
    const minute = Number(zonedMatch[5]);
    const second =
      zonedMatch[6] === undefined ? 0 : Number(zonedMatch[6]);
    if (!isValidCalendarDate(year, month, day)) return null;
    if (hour > 23 || minute > 59 || second > 59) return null;
    const offset = zonedMatch[8];
    if (offset !== "Z") {
      const offsetHours = Number(offset.slice(1, 3));
      const offsetMinutes = Number(offset.slice(4, 6));
      if (offsetHours > 23 || offsetMinutes > 59) return null;
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }

  const match = LOCAL_DATE_TIME_PATTERN.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const millisecond =
    match[7] === undefined ? 0 : Number(match[7].padEnd(3, "0"));

  if (!isValidCalendarDate(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const date = new Date(
    year,
    month - 1,
    day,
    hour,
    minute,
    second,
    millisecond
  );
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute ||
    date.getSeconds() !== second
  ) {
    return null;
  }
  return date.toISOString();
}

/** Formats an ISO date-time value for a `datetime-local` input. */
export function isoToDateTimeLocal(value: string): string {
  const trimmed = value.trim();
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return trimmed;
  const date = new Date(parsed);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
    date.getDate()
  )}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(
    date.getSeconds()
  )}`;
}

function formatListEntry(type: MetafieldType, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (baseType(type) === "date_time" && typeof value === "string") {
    return isoToDateTimeLocal(value);
  }
  return typeof value === "string" ? value : String(value);
}

/** Formats a stored API value for display in the matching form control. */
export function formatMetafieldValueForForm(
  type: MetafieldType,
  value: MetafieldValue | undefined
): string {
  if (isListType(type)) {
    if (!Array.isArray(value)) return "";
    return value.map((entry) => formatListEntry(type, entry)).join("\n");
  }

  if (value === undefined) {
    return "";
  }

  switch (type) {
    case "boolean":
      return typeof value === "boolean" ? String(value) : "";
    case "json":
      return JSON.stringify(value, null, 2) ?? "";
    case "date_time":
      return typeof value === "string" ? isoToDateTimeLocal(value) : "";
    case "integer":
    case "decimal":
      return typeof value === "number" ? String(value) : "";
    case "single_line_text":
    case "multi_line_text":
    case "date":
    case "url":
      return typeof value === "string" ? value : "";
    default:
      return "";
  }
}

/** Builds the initial form draft for every definition of an owner type. */
export function buildMetafieldFormState(
  definitions: MetafieldDefinitionDTO[],
  values: MetafieldDTO[]
): MetafieldFormDraft {
  const valueByDefinition = new Map(
    values.map((value) => [value.definitionId, value])
  );
  const draft: MetafieldFormDraft = {};
  for (const definition of definitions) {
    const existing = valueByDefinition.get(definition.id);
    draft[definition.id] = formatMetafieldValueForForm(
      definition.type,
      existing?.value
    );
  }
  return draft;
}

function fail(message: string): MetafieldFormParseResult {
  return { ok: false, message };
}

function ok(value: MetafieldValue): MetafieldFormParseResult {
  return { ok: true, value };
}

function validateTextRules(
  type: "single_line_text" | "multi_line_text",
  validations: MetafieldValidations,
  value: string
): string | null {
  if (type === "single_line_text" && /[\r\n]/.test(value)) {
    return "Value must be a single line.";
  }
  if (
    validations.minLength !== undefined &&
    value.length < validations.minLength
  ) {
    return `Must be at least ${validations.minLength} characters.`;
  }
  if (
    validations.maxLength !== undefined &&
    value.length > validations.maxLength
  ) {
    return `Must be at most ${validations.maxLength} characters.`;
  }
  if (
    Array.isArray(validations.choices) &&
    validations.choices.length > 0 &&
    !validations.choices.includes(value)
  ) {
    return `Value must be one of: ${validations.choices.join(", ")}.`;
  }
  if (validations.regex) {
    let pattern: RegExp;
    try {
      pattern = new RegExp(validations.regex);
    } catch {
      return "Definition has an invalid regex validation.";
    }
    if (!pattern.test(value)) {
      return "Value does not match the required pattern.";
    }
  }
  return null;
}

function parseNumberInput(
  kind: "integer" | "decimal",
  raw: string,
  validations: MetafieldValidations
): MetafieldFormParseResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return fail(kind === "integer" ? "Enter an integer." : "Enter a number.");
  }
  if (!NUMBER_PATTERN.test(trimmed)) {
    return fail(
      kind === "integer"
        ? "Enter a valid integer."
        : "Enter a valid decimal number."
    );
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return fail(
      kind === "integer"
        ? "Enter a valid integer."
        : "Enter a finite number."
    );
  }
  if (kind === "integer" && !Number.isSafeInteger(value)) {
    return fail("Enter a safe integer.");
  }
  if (validations.min !== undefined && value < validations.min) {
    return fail(`Value must be at least ${validations.min}.`);
  }
  if (validations.max !== undefined && value > validations.max) {
    return fail(`Value must be at most ${validations.max}.`);
  }
  return ok(value);
}

function normalizeTextValue(
  type: "single_line_text" | "multi_line_text",
  raw: string
): string {
  if (type === "single_line_text") {
    // Mirrors normalizeMetafieldValue in commerce-core.
    return raw.replace(/[\r\n]+/g, " ").trim();
  }
  return raw.replace(/\r\n?/g, "\n");
}

function parseSingleValue(
  type: MetafieldType,
  validations: MetafieldValidations,
  raw: string
): MetafieldFormParseResult {
  switch (type) {
    case "single_line_text":
    case "multi_line_text": {
      const normalized = normalizeTextValue(type, raw);
      const message = validateTextRules(type, validations, normalized);
      return message ? fail(message) : ok(normalized);
    }
    case "integer":
    case "decimal":
      return parseNumberInput(type, raw, validations);
    case "boolean":
      if (raw === "true") return ok(true);
      if (raw === "false") return ok(false);
      return fail("Choose true or false.");
    case "date": {
      const trimmed = raw.trim();
      if (!trimmed) return fail("Enter a date (YYYY-MM-DD).");
      const match = DATE_PATTERN.exec(trimmed);
      if (
        !match ||
        !isValidCalendarDate(
          Number(match[1]),
          Number(match[2]),
          Number(match[3])
        )
      ) {
        return fail("Enter a valid date (YYYY-MM-DD).");
      }
      return ok(trimmed);
    }
    case "date_time": {
      const trimmed = raw.trim();
      if (!trimmed) return fail("Enter a date and time.");
      const iso = toTimezoneQualifiedIso(trimmed);
      return iso ? ok(iso) : fail("Enter a valid date and time.");
    }
    case "url": {
      const trimmed = raw.trim();
      if (!trimmed || /\s/.test(trimmed)) {
        return fail("Enter a valid http(s) URL.");
      }
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return fail("URL must use http or https.");
        }
      } catch {
        return fail("Enter a valid http(s) URL.");
      }
      return ok(trimmed);
    }
    case "json": {
      const trimmed = raw.trim();
      if (!trimmed) return fail("Enter valid JSON.");
      try {
        return ok(JSON.parse(trimmed) as MetafieldValue);
      } catch (cause) {
        return fail(
          cause instanceof Error
            ? `Invalid JSON: ${cause.message}`
            : "Invalid JSON."
        );
      }
    }
    default:
      return fail("Unsupported metafield type.");
  }
}

function parseListValue(
  type: MetafieldType,
  validations: MetafieldValidations,
  raw: string
): MetafieldFormParseResult {
  const itemType = baseType(type);
  const entries =
    itemType === "single_line_text"
      ? raw
          .split(/\r?\n/)
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
      : raw
          .split(/[\n,]+/)
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0);

  if (
    validations.minItems !== undefined &&
    entries.length < validations.minItems
  ) {
    return fail(`Add at least ${validations.minItems} items.`);
  }
  if (
    validations.maxItems !== undefined &&
    entries.length > validations.maxItems
  ) {
    return fail(`Add at most ${validations.maxItems} items.`);
  }

  const parsed: MetafieldValue[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const result = parseSingleValue(itemType, validations, entries[index]);
    if (!result.ok) {
      return fail(`Item ${index + 1}: ${result.message}`);
    }
    parsed.push(result.value);
  }
  return ok(parsed);
}

/** Converts raw form text for a definition into a validated API value. */
export function parseMetafieldFormValue(
  definition: Pick<MetafieldDefinitionDTO, "type" | "validations">,
  raw: string
): MetafieldFormParseResult {
  const validations = definition.validations ?? {};
  if (isListType(definition.type)) {
    return parseListValue(definition.type, validations, raw);
  }
  return parseSingleValue(definition.type, validations, raw);
}

/** True when any definition's form value differs from its initial value. */
export function hasMetafieldChanges(
  definitions: MetafieldDefinitionDTO[],
  initialDraft: MetafieldFormDraft,
  currentDraft: MetafieldFormDraft
): boolean {
  return definitions.some(
    (definition) =>
      (initialDraft[definition.id] ?? "") !== (currentDraft[definition.id] ?? "")
  );
}

/**
 * Builds the PUT /metafields payload with only changed definitions and
 * reports per-definition client-side validation errors.
 */
export function buildMetafieldUpsertPlan(
  definitions: MetafieldDefinitionDTO[],
  initialDraft: MetafieldFormDraft,
  currentDraft: MetafieldFormDraft
): MetafieldUpsertPlan {
  const values: UpsertMetafieldValueRequest[] = [];
  const errors: Record<string, string> = {};

  for (const definition of definitions) {
    const initial = initialDraft[definition.id] ?? "";
    const current = currentDraft[definition.id] ?? "";
    if (initial === current) continue;

    const parsed = parseMetafieldFormValue(definition, current);
    if (!parsed.ok) {
      errors[definition.id] = parsed.message;
      continue;
    }
    values.push({ definitionId: definition.id, value: parsed.value });
  }

  return { values, errors };
}

/** Indexes stored value records by definition id. */
export function indexMetafieldValuesByDefinition(
  values: MetafieldDTO[]
): Map<string, MetafieldDTO> {
  return new Map(
    values.map((value) => [value.definitionId, value] as const)
  );
}

/** Plans the DELETE /metafields/:id call for a stored definition value. */
export function buildMetafieldDeletePlan(
  definition: Pick<MetafieldDefinitionDTO, "id" | "name">,
  values: MetafieldDTO[]
): MetafieldDeletePlan {
  const stored = values.find(
    (value) => value.definitionId === definition.id
  );
  if (!stored) {
    return {
      ok: false,
      message: `No stored value to remove for "${definition.name}".`,
    };
  }
  return {
    ok: true,
    definitionId: definition.id,
    valueId: stored.id,
  };
}

/** Removes a deleted value record from the cached owner values list. */
export function removeMetafieldValue(
  values: MetafieldDTO[],
  valueId: string
): MetafieldDTO[] {
  return values.filter((value) => value.id !== valueId);
}

/**
 * Rebuilds baseline/draft state after a stored value was deleted, resetting
 * the removed definition while preserving unsaved edits on other fields.
 */
export function applyMetafieldValueRemoval(
  definitions: MetafieldDefinitionDTO[],
  currentDraft: MetafieldFormDraft,
  remainingValues: MetafieldDTO[],
  removedDefinitionId: string
): MetafieldRemovalState {
  const nextInitial = buildMetafieldFormState(definitions, remainingValues);
  const nextDraft: MetafieldFormDraft = {};
  for (const definition of definitions) {
    nextDraft[definition.id] =
      definition.id === removedDefinitionId
        ? (nextInitial[definition.id] ?? "")
        : (currentDraft[definition.id] ??
          nextInitial[definition.id] ??
          "");
  }
  return {
    initialDraft: nextInitial,
    draft: nextDraft,
    dirty: hasMetafieldChanges(definitions, nextInitial, nextDraft),
  };
}
