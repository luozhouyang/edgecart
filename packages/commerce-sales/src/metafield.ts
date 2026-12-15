import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  like,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  CommerceError,
  ID_PREFIX,
  METAFIELD_IDENTIFIER_PATTERN,
  METAFIELD_OWNER_TYPES,
  METAFIELD_STOREFRONT_VISIBILITIES,
  METAFIELD_TYPES,
  MAX_METAFIELD_CHOICES,
  MAX_METAFIELD_CHOICE_LENGTH,
  MAX_METAFIELD_DESCRIPTION_LENGTH,
  MAX_METAFIELD_KEY_LENGTH,
  MAX_METAFIELD_LIST_ITEMS,
  MAX_METAFIELD_NAME_LENGTH,
  MAX_METAFIELD_NAMESPACE_LENGTH,
  MAX_METAFIELD_OWNER_BYTES,
  MAX_METAFIELD_VALIDATIONS_BYTES,
  isMetafieldPublicOwnerType,
  isUniqueViolation,
  errorMatchesConstraint,
  newId,
  serializedMetafieldValueBytes,
  validateMetafieldValue,
  metafield,
  metafieldDefinition,
  product,
  productVariant,
  productCollection,
  productCategory,
  customer,
  order,
  store,
  inChunks,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  ListParams,
  MetafieldOwnerType,
  MetafieldType,
  MetafieldValidations,
  MetafieldValue,
} from "@edgecart/commerce-core";
import type {
  CreateMetafieldDefinitionRequest,
  MetafieldDTO,
  MetafieldDefinitionDTO,
  UpdateMetafieldDefinitionRequest,
} from "@edgecart/contract";

export interface MetafieldDefinitionListResult {
  metafieldDefinitions: MetafieldDefinitionDTO[];
  count: number;
}

export interface MetafieldDefinitionListFilters {
  ownerType?: MetafieldOwnerType;
  namespace?: string;
  key?: string;
}

export interface ListMetafieldsForOwnerInput {
  ownerType: MetafieldOwnerType;
  ownerId: string;
}

export interface UpsertMetafieldsForOwnerInput {
  ownerType: MetafieldOwnerType;
  ownerId: string;
  values: Array<{ definitionId: string; value: unknown }>;
}

type MetafieldDefinitionRow = typeof metafieldDefinition.$inferSelect;
type MetafieldRow = typeof metafield.$inferSelect;

const MAX_VALIDATION_REGEX_LENGTH = 256;
const MAX_VALIDATION_REGEX_QUANTIFIERS = 32;
const METAFIELD_CAS_SENTINEL = "NOT NULL constraint failed: metafield.id";

/**
 * Definition writers compare-and-set on the observed `updated_at`. Tokens must
 * be strictly monotonic even when two writes land in the same millisecond so a
 * stale writer cannot match a fresh version.
 */
function nextMetafieldDefinitionVersion(observed: Date): Date {
  const now = Date.now();
  return new Date(
    now > observed.getTime() ? now : observed.getTime() + 1
  );
}

/**
 * Aborts the current D1 batch when the immediately preceding guarded UPDATE
 * matched zero rows. SQLite's `changes()` is that statement's result: a lost
 * compare-and-set inserts a NULL primary key, which violates NOT NULL and rolls
 * back every statement in the transaction. Must stay immediately after the CAS.
 */
function abortMetafieldBatchIfPreviousUpdateMissed(
  db: CommerceDatabase
) {
  return db.insert(metafield).select(
    db
      .select({
        id: sql`NULL`.as("id"),
        storeId: sql`NULL`.as("storeId"),
        definitionId: sql`NULL`.as("definitionId"),
        ownerType: sql`NULL`.as("ownerType"),
        ownerId: sql`NULL`.as("ownerId"),
        value: sql`NULL`.as("value"),
        createdAt: sql`0`.as("createdAt"),
        updatedAt: sql`0`.as("updatedAt"),
        deletedAt: sql`NULL`.as("deletedAt"),
      })
      .from(sql`(select 1)`)
      .where(sql`changes() = 0`)
  );
}

function assertOwnerType(value: unknown): asserts value is MetafieldOwnerType {
  if (
    typeof value !== "string" ||
    !(METAFIELD_OWNER_TYPES as readonly string[]).includes(value)
  ) {
    throw new CommerceError("invalid_data", "Invalid metafield owner type");
  }
}

function assertMetafieldType(value: unknown): asserts value is MetafieldType {
  if (
    typeof value !== "string" ||
    !(METAFIELD_TYPES as readonly string[]).includes(value)
  ) {
    throw new CommerceError("invalid_data", "Invalid metafield type");
  }
}

/**
 * Rejects patterns with quantified groups that are themselves quantified
 * (for example `(a+)+$`), which can trigger catastrophic backtracking.
 */
function hasNestedQuantifier(pattern: string): boolean {
  const groups: boolean[] = [];
  let inCharacterClass = false;
  let escaped = false;
  let quantifierCount = 0;

  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (inCharacterClass) {
      if (char === "]") {
        inCharacterClass = false;
      }
      continue;
    }
    if (char === "[") {
      inCharacterClass = true;
      continue;
    }
    if (char === "(") {
      // Skip group modifiers such as (?:...) and (?<name>...).
      if (pattern[index + 1] === "?") {
        index += 1;
      }
      groups.push(false);
      continue;
    }
    if (char === ")") {
      const groupHadQuantifier = groups.pop() ?? false;
      const next = pattern[index + 1];
      if (
        groupHadQuantifier &&
        (next === "+" || next === "*" || next === "?" || next === "{")
      ) {
        return true;
      }
      if (groupHadQuantifier && groups.length > 0) {
        groups[groups.length - 1] = true;
      }
      continue;
    }
    if (
      char === "+" ||
      char === "*" ||
      char === "?" ||
      char === "{"
    ) {
      quantifierCount += 1;
      if (groups.length > 0) {
        groups[groups.length - 1] = true;
      }
      if (quantifierCount > MAX_VALIDATION_REGEX_QUANTIFIERS) {
        return true;
      }
    }
  }
  return false;
}

function assertStorefrontVisibility(
  value: unknown
): asserts value is "none" | "public" {
  if (
    typeof value !== "string" ||
    !(METAFIELD_STOREFRONT_VISIBILITIES as readonly string[]).includes(value)
  ) {
    throw new CommerceError(
      "invalid_data",
      `storefrontVisibility must be one of: ${METAFIELD_STOREFRONT_VISIBILITIES.join(", ")}`
    );
  }
}

function normalizeIdentifier(
  value: unknown,
  field: "namespace" | "key"
): string {
  if (typeof value !== "string" || value === "") {
    throw new CommerceError("invalid_data", `${field} is required`);
  }
  const maxLength =
    field === "namespace"
      ? MAX_METAFIELD_NAMESPACE_LENGTH
      : MAX_METAFIELD_KEY_LENGTH;
  if (value.length > maxLength) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be at most ${maxLength} characters`
    );
  }
  if (!METAFIELD_IDENTIFIER_PATTERN.test(value)) {
    throw new CommerceError(
      "invalid_data",
      `${field} must match ^[a-z][a-z0-9_]*$`
    );
  }
  return value;
}

function normalizeName(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new CommerceError("invalid_data", "name is required");
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_METAFIELD_NAME_LENGTH) {
    throw new CommerceError(
      "invalid_data",
      `name must be at most ${MAX_METAFIELD_NAME_LENGTH} characters`
    );
  }
  return trimmed;
}

function normalizeDescription(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new CommerceError("invalid_data", "description must be a string");
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_METAFIELD_DESCRIPTION_LENGTH) {
    throw new CommerceError(
      "invalid_data",
      `description must be at most ${MAX_METAFIELD_DESCRIPTION_LENGTH} characters`
    );
  }
  return trimmed === "" ? null : trimmed;
}

function resolveStorefrontVisibility(
  ownerType: MetafieldOwnerType,
  requested: unknown
): "none" | "public" {
  const visibility = requested ?? "none";
  assertStorefrontVisibility(visibility);
  if (!isMetafieldPublicOwnerType(ownerType)) {
    return "none";
  }
  return visibility;
}

function validateDefinitionValidations(
  type: MetafieldType,
  raw: unknown
): MetafieldValidations | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new CommerceError("invalid_data", "validations must be an object");
  }
  const record = raw as Record<string, unknown>;
  const isList = type.startsWith("list.");
  const base = isList ? type.slice(5) : type;
  const isText = base === "single_line_text" || base === "multi_line_text";
  const isNumber = base === "integer" || base === "decimal";

  const allowed = new Set<string>();
  if (isText) {
    allowed.add("minLength");
    allowed.add("maxLength");
    allowed.add("regex");
    allowed.add("choices");
  }
  if (isNumber) {
    allowed.add("min");
    allowed.add("max");
  }
  if (isList) {
    allowed.add("minItems");
    allowed.add("maxItems");
  }

  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new CommerceError(
        "invalid_data",
        `Validation "${key}" is not supported for type ${type}`
      );
    }
  }

  const result: MetafieldValidations = {};
  const readNonNegativeInteger = (
    key: string,
    maxValue?: number
  ): number | undefined => {
    const value = record[key];
    if (value === undefined) return undefined;
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 0 ||
      (maxValue !== undefined && value > maxValue)
    ) {
      throw new CommerceError(
        "invalid_data",
        maxValue === undefined
          ? `${key} must be a non-negative integer`
          : `${key} must be an integer between 0 and ${maxValue}`
      );
    }
    return value;
  };
  const readFiniteNumber = (key: string): number | undefined => {
    const value = record[key];
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new CommerceError("invalid_data", `${key} must be a finite number`);
    }
    return value;
  };

  if (isText) {
    const minLength = readNonNegativeInteger(
      "minLength",
      MAX_METAFIELD_VALIDATIONS_BYTES
    );
    const maxLength = readNonNegativeInteger(
      "maxLength",
      MAX_METAFIELD_VALIDATIONS_BYTES
    );
    if (
      minLength !== undefined &&
      maxLength !== undefined &&
      minLength > maxLength
    ) {
      throw new CommerceError(
        "invalid_data",
        "minLength must be less than or equal to maxLength"
      );
    }
    if (minLength !== undefined) result.minLength = minLength;
    if (maxLength !== undefined) result.maxLength = maxLength;
    if (record.regex !== undefined) {
      if (typeof record.regex !== "string") {
        throw new CommerceError("invalid_data", "regex must be a string");
      }
      if (record.regex.length > MAX_VALIDATION_REGEX_LENGTH) {
        throw new CommerceError(
          "invalid_data",
          `regex must be at most ${MAX_VALIDATION_REGEX_LENGTH} characters`
        );
      }
      if (hasNestedQuantifier(record.regex)) {
        throw new CommerceError(
          "invalid_data",
          "regex is too complex; avoid nested quantifiers"
        );
      }
      try {
        new RegExp(record.regex);
      } catch {
        throw new CommerceError("invalid_data", "regex is not a valid pattern");
      }
      result.regex = record.regex;
    }
    if (record.choices !== undefined) {
      if (
        !Array.isArray(record.choices) ||
        record.choices.some((choice) => typeof choice !== "string")
      ) {
        throw new CommerceError(
          "invalid_data",
          "choices must be an array of strings"
        );
      }
      if (record.choices.length > MAX_METAFIELD_CHOICES) {
        throw new CommerceError(
          "invalid_data",
          `choices must contain at most ${MAX_METAFIELD_CHOICES} entries`
        );
      }
      if (
        record.choices.some(
          (choice) =>
            typeof choice === "string" &&
            choice.length > MAX_METAFIELD_CHOICE_LENGTH
        )
      ) {
        throw new CommerceError(
          "invalid_data",
          `choices must be at most ${MAX_METAFIELD_CHOICE_LENGTH} characters each`
        );
      }
      result.choices = record.choices as string[];
    }
  }
  if (isNumber) {
    const min = readFiniteNumber("min");
    const max = readFiniteNumber("max");
    if (min !== undefined && max !== undefined && min > max) {
      throw new CommerceError(
        "invalid_data",
        "min must be less than or equal to max"
      );
    }
    if (min !== undefined) result.min = min;
    if (max !== undefined) result.max = max;
  }
  if (isList) {
    const minItems = readNonNegativeInteger(
      "minItems",
      MAX_METAFIELD_LIST_ITEMS
    );
    const maxItems = readNonNegativeInteger(
      "maxItems",
      MAX_METAFIELD_LIST_ITEMS
    );
    if (
      minItems !== undefined &&
      maxItems !== undefined &&
      minItems > maxItems
    ) {
      throw new CommerceError(
        "invalid_data",
        "minItems must be less than or equal to maxItems"
      );
    }
    if (minItems !== undefined) result.minItems = minItems;
    if (maxItems !== undefined) result.maxItems = maxItems;
  }
  if (serializedMetafieldValueBytes(result) > MAX_METAFIELD_VALIDATIONS_BYTES) {
    throw new CommerceError("invalid_data", "validations are too large");
  }
  return result;
}

function toMetafieldDefinitionDTO(
  row: MetafieldDefinitionRow,
  valueCount: number
): MetafieldDefinitionDTO {
  return {
    id: row.id,
    ownerType: row.ownerType,
    namespace: row.namespace,
    key: row.key,
    name: row.name,
    description: row.description ?? null,
    type: row.type,
    validations: row.validations ?? null,
    storefrontVisibility: row.storefrontVisibility,
    valueCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toMetafieldDTO(row: {
  metafield: MetafieldRow;
  definition: MetafieldDefinitionRow;
}): MetafieldDTO {
  return {
    id: row.metafield.id,
    definitionId: row.metafield.definitionId,
    ownerType: row.metafield.ownerType,
    ownerId: row.metafield.ownerId,
    namespace: row.definition.namespace,
    key: row.definition.key,
    name: row.definition.name,
    description: row.definition.description ?? null,
    type: row.definition.type,
    validations: row.definition.validations ?? null,
    storefrontVisibility: row.definition.storefrontVisibility,
    value: row.metafield.value,
    createdAt: row.metafield.createdAt.toISOString(),
    updatedAt: row.metafield.updatedAt.toISOString(),
  };
}

async function getMetafieldDefinitionRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<MetafieldDefinitionRow> {
  const [row] = await db
    .select()
    .from(metafieldDefinition)
    .where(
      and(
        eq(metafieldDefinition.id, id),
        eq(metafieldDefinition.storeId, storeId),
        isNull(metafieldDefinition.deletedAt)
      )
    )
    .limit(1);
  if (!row) {
    throw new CommerceError("not_found", "Metafield definition not found");
  }
  return row;
}

async function countDefinitionValues(
  db: CommerceDatabase,
  storeId: string,
  definitionId: string
): Promise<number> {
  const [row] = await db
    .select({ value: count() })
    .from(metafield)
    .where(
      and(
        eq(metafield.storeId, storeId),
        eq(metafield.definitionId, definitionId),
        isNull(metafield.deletedAt)
      )
    );
  return Number(row?.value ?? 0);
}

export async function createMetafieldDefinitionForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreateMetafieldDefinitionRequest
): Promise<MetafieldDefinitionDTO> {
  assertOwnerType(input.ownerType);
  assertMetafieldType(input.type);
  const namespace = normalizeIdentifier(input.namespace, "namespace");
  const key = normalizeIdentifier(input.key, "key");
  const name = normalizeName(input.name);
  const description = normalizeDescription(input.description);
  const validations = validateDefinitionValidations(
    input.type,
    input.validations
  );
  const storefrontVisibility = resolveStorefrontVisibility(
    input.ownerType,
    input.storefrontVisibility
  );

  const id = newId(ID_PREFIX.metafieldDefinition);
  try {
    await db.insert(metafieldDefinition).values({
      id,
      storeId,
      ownerType: input.ownerType,
      namespace,
      key,
      name,
      description,
      type: input.type,
      validations,
      storefrontVisibility,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "conflict",
        "A metafield definition already exists for this owner type, namespace and key"
      );
    }
    throw error;
  }

  const row = await getMetafieldDefinitionRow(db, storeId, id);
  return toMetafieldDefinitionDTO(row, 0);
}

export async function listMetafieldDefinitionsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: MetafieldDefinitionListFilters = {}
): Promise<MetafieldDefinitionListResult> {
  const conditions: SQL[] = [
    eq(metafieldDefinition.storeId, storeId),
    isNull(metafieldDefinition.deletedAt),
  ];
  if (filters.ownerType !== undefined) {
    assertOwnerType(filters.ownerType);
    conditions.push(eq(metafieldDefinition.ownerType, filters.ownerType));
  }
  if (filters.namespace) {
    conditions.push(eq(metafieldDefinition.namespace, filters.namespace));
  }
  if (filters.key) {
    conditions.push(eq(metafieldDefinition.key, filters.key));
  }
  if (params.q) {
    const pattern = `%${params.q}%`;
    const search = or(
      like(metafieldDefinition.name, pattern),
      like(metafieldDefinition.namespace, pattern),
      like(metafieldDefinition.key, pattern)
    );
    if (search) {
      conditions.push(search);
    }
  }
  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(metafieldDefinition)
    .where(where);

  const orderColumn =
    params.order?.field === "name"
      ? metafieldDefinition.name
      : params.order?.field === "namespace"
        ? metafieldDefinition.namespace
        : params.order?.field === "key"
          ? metafieldDefinition.key
          : params.order?.field === "updated_at"
            ? metafieldDefinition.updatedAt
            : metafieldDefinition.createdAt;
  const direction =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(metafieldDefinition)
    .where(where)
    .orderBy(direction, asc(metafieldDefinition.id))
    .limit(params.limit)
    .offset(params.offset);

  const counts = new Map<string, number>();
  if (rows.length > 0) {
    const valueRows = await inChunks(rows.map((row) => row.id), (part) =>
      db
        .select({
          definitionId: metafield.definitionId,
          value: count(),
        })
        .from(metafield)
        .where(
          and(
            eq(metafield.storeId, storeId),
            inArray(metafield.definitionId, part),
            isNull(metafield.deletedAt)
          )
        )
        .groupBy(metafield.definitionId)
    );
    for (const row of valueRows) {
      counts.set(row.definitionId, Number(row.value));
    }
  }

  return {
    metafieldDefinitions: rows.map((row) =>
      toMetafieldDefinitionDTO(row, counts.get(row.id) ?? 0)
    ),
    count: Number(value),
  };
}

export async function updateMetafieldDefinitionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  input: UpdateMetafieldDefinitionRequest
): Promise<MetafieldDefinitionDTO> {
  const existing = await getMetafieldDefinitionRow(db, storeId, id);

  const namespace =
    input.namespace !== undefined
      ? normalizeIdentifier(input.namespace, "namespace")
      : existing.namespace;
  const key =
    input.key !== undefined
      ? normalizeIdentifier(input.key, "key")
      : existing.key;
  const name =
    input.name !== undefined ? normalizeName(input.name) : existing.name;
  const description =
    input.description !== undefined
      ? normalizeDescription(input.description)
      : existing.description;
  const type = input.type ?? existing.type;
  assertMetafieldType(type);

  let validations: MetafieldValidations | null;
  if (input.validations !== undefined) {
    validations = validateDefinitionValidations(type, input.validations);
  } else if (input.type !== undefined && input.type !== existing.type) {
    validations = validateDefinitionValidations(type, existing.validations);
  } else {
    validations = existing.validations ?? null;
  }

  const storefrontVisibility = resolveStorefrontVisibility(
    existing.ownerType,
    input.storefrontVisibility ?? existing.storefrontVisibility
  );

  const typeOrRulesChanged =
    type !== existing.type ||
    JSON.stringify(validations) !== JSON.stringify(existing.validations ?? null);
  const valueUpdates: BatchItem<"sqlite">[] = [];
  if (typeOrRulesChanged) {
    const valueRows = await db
      .select({ id: metafield.id, value: metafield.value })
      .from(metafield)
      .where(
        and(
          eq(metafield.storeId, storeId),
          eq(metafield.definitionId, id),
          isNull(metafield.deletedAt)
        )
      );
    const normalizedAt = new Date();
    for (const row of valueRows) {
      const checked = validateMetafieldValue(type, validations ?? {}, row.value);
      if (!checked.ok) {
        throw new CommerceError(
          "conflict",
          `Existing metafield values do not satisfy the updated definition: ${checked.message}`
        );
      }
      if (JSON.stringify(checked.value) !== JSON.stringify(row.value)) {
        valueUpdates.push(
          db
            .update(metafield)
            .set({
              value: checked.value as MetafieldValue,
              updatedAt: normalizedAt,
            })
            .where(
              and(
                eq(metafield.id, row.id),
                eq(metafield.storeId, storeId),
                eq(metafield.definitionId, id),
                isNull(metafield.deletedAt)
              )
            )
        );
      }
    }
  }

  const definitionUpdate = db
    .update(metafieldDefinition)
    .set({
      namespace,
      key,
      name,
      description,
      type,
      validations,
      storefrontVisibility,
      updatedAt: nextMetafieldDefinitionVersion(existing.updatedAt),
    })
    .where(
      and(
        eq(metafieldDefinition.id, id),
        eq(metafieldDefinition.storeId, storeId),
        eq(metafieldDefinition.updatedAt, existing.updatedAt),
        isNull(metafieldDefinition.deletedAt)
      )
    );
  try {
    await db.batch([
      definitionUpdate,
      abortMetafieldBatchIfPreviousUpdateMissed(db),
      ...valueUpdates,
    ]);
  } catch (error) {
    if (errorMatchesConstraint(error, METAFIELD_CAS_SENTINEL)) {
      throw new CommerceError(
        "conflict",
        "Metafield definition changed concurrently; refresh and retry"
      );
    }
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "conflict",
        "A metafield definition already exists for this owner type, namespace and key"
      );
    }
    throw error;
  }

  const updated = await getMetafieldDefinitionRow(db, storeId, id);
  const valueCount = await countDefinitionValues(db, storeId, id);
  return toMetafieldDefinitionDTO(updated, valueCount);
}

export async function deleteMetafieldDefinitionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  force = false
): Promise<string> {
  await getMetafieldDefinitionRow(db, storeId, id);

  const now = new Date();
  if (!force) {
    // Guard the definition soft-delete in the same statement so a value
    // inserted after the existence check cannot be silently orphaned.
    const [removed] = await db
      .update(metafieldDefinition)
      .set({ deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(metafieldDefinition.id, id),
          eq(metafieldDefinition.storeId, storeId),
          isNull(metafieldDefinition.deletedAt),
          notExists(
            db
              .select({ id: metafield.id })
              .from(metafield)
              .where(
                and(
                  eq(metafield.storeId, storeId),
                  eq(metafield.definitionId, id),
                  isNull(metafield.deletedAt)
                )
              )
          )
        )
      )
      .returning({ id: metafieldDefinition.id });

    if (!removed) {
      const [active] = await db
        .select({ id: metafieldDefinition.id })
        .from(metafieldDefinition)
        .where(
          and(
            eq(metafieldDefinition.id, id),
            eq(metafieldDefinition.storeId, storeId),
            isNull(metafieldDefinition.deletedAt)
          )
        )
        .limit(1);
      if (active) {
        throw new CommerceError(
          "conflict",
          "Metafield definition has values; pass force to delete it and its values"
        );
      }
      throw new CommerceError("not_found", "Metafield definition not found");
    }
    return id;
  }

  await db.batch([
    db
      .update(metafieldDefinition)
      .set({ deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(metafieldDefinition.id, id),
          eq(metafieldDefinition.storeId, storeId),
          isNull(metafieldDefinition.deletedAt)
        )
      ),
    db
      .update(metafield)
      .set({ deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(metafield.storeId, storeId),
          eq(metafield.definitionId, id),
          isNull(metafield.deletedAt)
        )
      ),
  ]);
  return id;
}

export async function assertOwnerExists(
  db: CommerceDatabase,
  storeId: string,
  ownerType: MetafieldOwnerType,
  ownerId: string
): Promise<void> {
  assertOwnerType(ownerType);
  if (typeof ownerId !== "string" || ownerId.trim() === "") {
    throw new CommerceError("invalid_data", "ownerId is required");
  }

  let found = false;
  switch (ownerType) {
    case "product": {
      const [row] = await db
        .select({ id: product.id })
        .from(product)
        .where(
          and(
            eq(product.id, ownerId),
            eq(product.storeId, storeId),
            isNull(product.deletedAt)
          )
        )
        .limit(1);
      found = !!row;
      break;
    }
    case "product_variant": {
      const [row] = await db
        .select({ id: productVariant.id })
        .from(productVariant)
        .where(
          and(
            eq(productVariant.id, ownerId),
            eq(productVariant.storeId, storeId),
            isNull(productVariant.deletedAt)
          )
        )
        .limit(1);
      found = !!row;
      break;
    }
    case "collection": {
      const [row] = await db
        .select({ id: productCollection.id })
        .from(productCollection)
        .where(
          and(
            eq(productCollection.id, ownerId),
            eq(productCollection.storeId, storeId),
            isNull(productCollection.deletedAt)
          )
        )
        .limit(1);
      found = !!row;
      break;
    }
    case "category": {
      const [row] = await db
        .select({ id: productCategory.id })
        .from(productCategory)
        .where(
          and(
            eq(productCategory.id, ownerId),
            eq(productCategory.storeId, storeId),
            isNull(productCategory.deletedAt)
          )
        )
        .limit(1);
      found = !!row;
      break;
    }
    case "customer": {
      const [row] = await db
        .select({ id: customer.id })
        .from(customer)
        .where(
          and(
            eq(customer.id, ownerId),
            eq(customer.storeId, storeId),
            isNull(customer.deletedAt)
          )
        )
        .limit(1);
      found = !!row;
      break;
    }
    case "order": {
      const [row] = await db
        .select({ id: order.id })
        .from(order)
        .where(
          and(
            eq(order.id, ownerId),
            eq(order.storeId, storeId),
            isNull(order.deletedAt)
          )
        )
        .limit(1);
      found = !!row;
      break;
    }
    case "store": {
      if (ownerId !== storeId) {
        found = false;
        break;
      }
      const [row] = await db
        .select({ id: store.id })
        .from(store)
        .where(and(eq(store.id, ownerId), isNull(store.deletedAt)))
        .limit(1);
      found = !!row;
      break;
    }
  }

  if (!found) {
    throw new CommerceError(
      "invalid_data",
      "Metafield owner does not exist in this store"
    );
  }
}

export async function listMetafieldsForOwner(
  db: CommerceDatabase,
  storeId: string,
  input: ListMetafieldsForOwnerInput
): Promise<MetafieldDTO[]> {
  assertOwnerType(input.ownerType);
  if (typeof input.ownerId !== "string" || input.ownerId.trim() === "") {
    throw new CommerceError("invalid_data", "ownerId is required");
  }

  const rows = await db
    .select({
      metafield,
      definition: metafieldDefinition,
    })
    .from(metafield)
    .innerJoin(
      metafieldDefinition,
      eq(metafieldDefinition.id, metafield.definitionId)
    )
    .where(
      and(
        eq(metafield.storeId, storeId),
        eq(metafield.ownerType, input.ownerType),
        eq(metafield.ownerId, input.ownerId),
        isNull(metafield.deletedAt),
        eq(metafieldDefinition.storeId, storeId),
        isNull(metafieldDefinition.deletedAt)
      )
    )
    .orderBy(
      asc(metafieldDefinition.namespace),
      asc(metafieldDefinition.key),
      asc(metafield.createdAt)
    );

  return rows.map((row) => toMetafieldDTO(row));
}

export async function upsertMetafieldsForOwner(
  db: CommerceDatabase,
  storeId: string,
  input: UpsertMetafieldsForOwnerInput
): Promise<MetafieldDTO[]> {
  assertOwnerType(input.ownerType);
  if (typeof input.ownerId !== "string" || input.ownerId.trim() === "") {
    throw new CommerceError("invalid_data", "ownerId is required");
  }
  if (!Array.isArray(input.values)) {
    throw new CommerceError("invalid_data", "values must be an array");
  }

  const seenDefinitions = new Set<string>();
  for (const entry of input.values) {
    if (
      typeof entry.definitionId !== "string" ||
      entry.definitionId.trim() === ""
    ) {
      throw new CommerceError("invalid_data", "definitionId is required");
    }
    if (seenDefinitions.has(entry.definitionId)) {
      throw new CommerceError("invalid_data", "Duplicate definition in values");
    }
    seenDefinitions.add(entry.definitionId);
  }

  const definitionsById = new Map<string, MetafieldDefinitionRow>();
  if (input.values.length > 0) {
    const definitions = await db
      .select()
      .from(metafieldDefinition)
      .where(
        and(
          eq(metafieldDefinition.storeId, storeId),
          inArray(
            metafieldDefinition.id,
            input.values.map((entry) => entry.definitionId)
          ),
          isNull(metafieldDefinition.deletedAt)
        )
      );
    for (const definition of definitions) {
      definitionsById.set(definition.id, definition);
    }
  }

  const validated: Array<{
    definition: MetafieldDefinitionRow;
    value: MetafieldValue;
  }> = [];
  for (const entry of input.values) {
    const definition = definitionsById.get(entry.definitionId);
    if (!definition || definition.ownerType !== input.ownerType) {
      throw new CommerceError("invalid_data", "Unknown definition");
    }
    const checked = validateMetafieldValue(
      definition.type,
      definition.validations ?? {},
      entry.value
    );
    if (!checked.ok) {
      throw new CommerceError("invalid_data", checked.message);
    }
    validated.push({
      definition,
      value: checked.value as MetafieldValue,
    });
  }

  await assertOwnerExists(db, storeId, input.ownerType, input.ownerId);

  if (validated.length === 0) {
    return await listMetafieldsForOwner(db, storeId, input);
  }

  const existingRows = await db
    .select()
    .from(metafield)
    .where(
      and(
        eq(metafield.storeId, storeId),
        eq(metafield.ownerType, input.ownerType),
        eq(metafield.ownerId, input.ownerId)
      )
    );
  const incomingDefinitionIds = new Set(
    validated.map((entry) => entry.definition.id)
  );
  let totalBytes = 0;
  for (const row of existingRows) {
    if (
      row.deletedAt === null &&
      !incomingDefinitionIds.has(row.definitionId)
    ) {
      totalBytes += serializedMetafieldValueBytes(row.value);
    }
  }
  for (const entry of validated) {
    totalBytes += serializedMetafieldValueBytes(entry.value);
  }
  if (totalBytes > MAX_METAFIELD_OWNER_BYTES) {
    throw new CommerceError(
      "invalid_data",
      `Metafield values for this owner exceed the maximum size of ${MAX_METAFIELD_OWNER_BYTES} bytes`
    );
  }
  const existingByDefinition = new Map<string, MetafieldRow>();
  for (const row of existingRows) {
    const current = existingByDefinition.get(row.definitionId);
    if (!current) {
      existingByDefinition.set(row.definitionId, row);
      continue;
    }
    if (current.deletedAt !== null && row.deletedAt === null) {
      existingByDefinition.set(row.definitionId, row);
    } else if (
      current.deletedAt !== null &&
      row.deletedAt !== null &&
      row.updatedAt > current.updatedAt
    ) {
      existingByDefinition.set(row.definitionId, row);
    }
  }

  const statements: BatchItem<"sqlite">[] = [];
  for (const entry of validated) {
    // Touch the observed definition version in the same transaction as the
    // value write. A concurrent definition update or delete changes or removes
    // that version, so this CAS misses and the sentinel aborts the whole batch.
    statements.push(
      db
        .update(metafieldDefinition)
        .set({
          updatedAt: nextMetafieldDefinitionVersion(
            entry.definition.updatedAt
          ),
        })
        .where(
          and(
            eq(metafieldDefinition.id, entry.definition.id),
            eq(metafieldDefinition.storeId, storeId),
            eq(metafieldDefinition.updatedAt, entry.definition.updatedAt),
            isNull(metafieldDefinition.deletedAt)
          )
        ),
      abortMetafieldBatchIfPreviousUpdateMissed(db)
    );
    const existing = existingByDefinition.get(entry.definition.id);
    const now = new Date();
    if (existing) {
      statements.push(
        db
          .update(metafield)
          .set({
            ownerType: entry.definition.ownerType,
            value: entry.value,
            deletedAt: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(metafield.id, existing.id),
              eq(metafield.storeId, storeId),
              eq(metafield.definitionId, entry.definition.id),
              eq(metafield.ownerId, input.ownerId)
            )
          )
      );
    } else {
      statements.push(
        db.insert(metafield).values({
          id: newId(ID_PREFIX.metafield),
          storeId,
          definitionId: entry.definition.id,
          ownerType: entry.definition.ownerType,
          ownerId: input.ownerId,
          value: entry.value,
        })
      );
    }
  }

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    if (
      errorMatchesConstraint(error, METAFIELD_CAS_SENTINEL) ||
      isUniqueViolation(error)
    ) {
      throw new CommerceError(
        "conflict",
        "Metafield values changed concurrently; refresh and retry"
      );
    }
    throw error;
  }

  return await listMetafieldsForOwner(db, storeId, input);
}

export async function deleteMetafieldValueForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<string> {
  const [row] = await db
    .select({ id: metafield.id })
    .from(metafield)
    .where(
      and(
        eq(metafield.id, id),
        eq(metafield.storeId, storeId),
        isNull(metafield.deletedAt)
      )
    )
    .limit(1);
  if (!row) {
    throw new CommerceError("not_found", "Metafield value not found");
  }

  const now = new Date();
  await db
    .update(metafield)
    .set({ deletedAt: now, updatedAt: now })
    .where(
      and(
        eq(metafield.id, id),
        eq(metafield.storeId, storeId),
        isNull(metafield.deletedAt)
      )
    );
  return id;
}
