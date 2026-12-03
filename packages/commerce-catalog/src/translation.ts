import { and, asc, eq, inArray } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  chunk,
  CommerceError,
  ID_PREFIX,
  newId,
  optionalEnum,
  requiredString,
  toTranslationDTO,
  TRANSLATION_ENTITY_TYPES,
  translation,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  ProductCategoryDTO,
  ProductCollectionDTO,
  ProductDTO,
  TranslationDTO,
  TranslationEntityType,
} from "@edgecart/commerce-core";
import { assertRequestObject } from "./_request";

/** Field names a translation payload may carry. */
export const TRANSLATION_FIELDS = [
  "title",
  "subtitle",
  "description",
  "handle",
  "name",
] as const;
export type TranslationField = (typeof TRANSLATION_FIELDS)[number];

/** API `translations` map on a translation upsert payload. */
export interface TranslationValuesRequest {
  title?: string;
  subtitle?: string;
  description?: string;
  handle?: string;
  name?: string;
}

/** API body of `POST /translations`. Untrusted fields, all optional. */
export interface TranslationRequest {
  entity_type?: TranslationEntityType;
  entity_id?: string;
  locale?: string;
  translations?: TranslationValuesRequest | null;
}

const ALLOWED_FIELDS: Record<TranslationEntityType, readonly TranslationField[]> =
  {
    product: ["title", "subtitle", "description", "handle"],
    product_variant: ["title"],
    product_collection: ["title", "handle"],
    product_category: ["name", "description", "handle"],
  };

export async function upsertTranslationsForStore(
  db: CommerceDatabase,
  storeId: string,
  body: TranslationRequest
): Promise<TranslationDTO[]> {
  const input = parseTranslationInput(body);
  const statements: BatchItem<"sqlite">[] = [];

  for (const field of Object.keys(input.translations)) {
    if (!isTranslationField(field)) {
      continue;
    }
    const value = input.translations[field];
    if (value === undefined) {
      continue;
    }
    statements.push(
      db
        .insert(translation)
        .values({
          id: newId(ID_PREFIX.translation),
          storeId,
          entityType: input.entityType,
          entityId: input.entityId,
          locale: input.locale,
          field,
          value,
        })
        .onConflictDoUpdate({
          target: [
            translation.storeId,
            translation.entityType,
            translation.entityId,
            translation.locale,
            translation.field,
          ],
          set: { value, updatedAt: new Date() },
        })
    );
  }

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

  return await listTranslationsForStore(db, storeId, {
    entityType: input.entityType,
    entityId: input.entityId,
    locale: input.locale,
  });
}

export async function listTranslationsForStore(
  db: CommerceDatabase,
  storeId: string,
  filters: {
    entityType?: string;
    entityId?: string;
    locale?: string;
  } = {}
): Promise<TranslationDTO[]> {
  const conditions = [eq(translation.storeId, storeId)];
  if (filters.entityType) {
    conditions.push(
      eq(translation.entityType, filters.entityType as TranslationEntityType)
    );
  }
  if (filters.entityId) {
    conditions.push(eq(translation.entityId, filters.entityId));
  }
  if (filters.locale) {
    conditions.push(eq(translation.locale, filters.locale));
  }

  const rows = await db
    .select()
    .from(translation)
    .where(and(...conditions))
    .orderBy(asc(translation.createdAt));

  return rows.map(toTranslationDTO);
}

export async function deleteTranslationForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<void> {
  const [row] = await db
    .select({ id: translation.id })
    .from(translation)
    .where(
      and(eq(translation.id, id), eq(translation.storeId, storeId))
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Translation not found");
  }

  await db
    .delete(translation)
    .where(and(eq(translation.id, id), eq(translation.storeId, storeId)));
}

export async function applyProductTranslationsForStore(
  db: CommerceDatabase,
  storeId: string,
  locale: string | undefined,
  products: ProductDTO[]
): Promise<ProductDTO[]> {
  if (!locale || products.length === 0) {
    return products;
  }

  const productIds = products.map((product) => product.id);
  const variantIds = products.flatMap((product) =>
    product.variants.map((variant) => variant.id)
  );
  const collectionIds = products
    .map((product) => product.collection?.id)
    .filter(isString);
  const categoryIds = products.flatMap((product) =>
    product.categories.map((category) => category.id)
  );

  const [
    productValues,
    variantValues,
    collectionValues,
    categoryValues,
  ] = await Promise.all([
    loadTranslationValuesForStore(db, storeId, locale, "product", productIds),
    loadTranslationValuesForStore(
      db,
      storeId,
      locale,
      "product_variant",
      variantIds
    ),
    loadTranslationValuesForStore(
      db,
      storeId,
      locale,
      "product_collection",
      collectionIds
    ),
    loadTranslationValuesForStore(
      db,
      storeId,
      locale,
      "product_category",
      categoryIds
    ),
  ]);

  if (
    productValues.size === 0 &&
    variantValues.size === 0 &&
    collectionValues.size === 0 &&
    categoryValues.size === 0
  ) {
    return products;
  }

  return products.map((product) => ({
    ...product,
    ...(productValues.has(`${product.id}:title`)
      ? { title: productValues.get(`${product.id}:title`)! }
      : {}),
    ...(productValues.has(`${product.id}:subtitle`)
      ? { subtitle: productValues.get(`${product.id}:subtitle`)! }
      : {}),
    ...(productValues.has(`${product.id}:description`)
      ? { description: productValues.get(`${product.id}:description`)! }
      : {}),
    ...(productValues.has(`${product.id}:handle`)
      ? { handle: productValues.get(`${product.id}:handle`)! }
      : {}),
    collection: product.collection
      ? translateCollection(product.collection, collectionValues)
      : null,
    categories: product.categories.map((category) =>
      translateCategory(category, categoryValues)
    ),
    variants: product.variants.map((variant) => ({
      ...variant,
      ...(variantValues.has(`${variant.id}:title`)
        ? { title: variantValues.get(`${variant.id}:title`)! }
        : {}),
    })),
  }));
}

export async function applyCategoryTranslationsForStore(
  db: CommerceDatabase,
  storeId: string,
  locale: string | undefined,
  categories: ProductCategoryDTO[]
): Promise<ProductCategoryDTO[]> {
  if (!locale || categories.length === 0) {
    return categories;
  }

  const values = await loadTranslationValuesForStore(
    db,
    storeId,
    locale,
    "product_category",
    categories.map((category) => category.id)
  );

  if (values.size === 0) {
    return categories;
  }

  return categories.map((category) => translateCategory(category, values));
}

export async function applyCollectionTranslationsForStore(
  db: CommerceDatabase,
  storeId: string,
  locale: string | undefined,
  collections: ProductCollectionDTO[]
): Promise<ProductCollectionDTO[]> {
  if (!locale || collections.length === 0) {
    return collections;
  }

  const values = await loadTranslationValuesForStore(
    db,
    storeId,
    locale,
    "product_collection",
    collections.map((collection) => collection.id)
  );

  if (values.size === 0) {
    return collections;
  }

  return collections.map((collection) =>
    translateCollection(collection, values)
  );
}

function translateCategory(
  category: ProductCategoryDTO,
  values: Map<string, string>
): ProductCategoryDTO {
  return {
    ...category,
    ...(values.has(`${category.id}:name`)
      ? { name: values.get(`${category.id}:name`)! }
      : {}),
    ...(values.has(`${category.id}:description`)
      ? { description: values.get(`${category.id}:description`)! }
      : {}),
    ...(values.has(`${category.id}:handle`)
      ? { handle: values.get(`${category.id}:handle`)! }
      : {}),
  };
}

function translateCollection(
  collection: ProductCollectionDTO,
  values: Map<string, string>
): ProductCollectionDTO {
  return {
    ...collection,
    ...(values.has(`${collection.id}:title`)
      ? { title: values.get(`${collection.id}:title`)! }
      : {}),
    ...(values.has(`${collection.id}:handle`)
      ? { handle: values.get(`${collection.id}:handle`)! }
      : {}),
  };
}

function isString(value: string | null | undefined): value is string {
  return typeof value === "string";
}

/**
 * Loads `entityId:field -> value` for one locale/entity type. Entity IDs are
 * chunked so translation reads stay under D1's bound-parameter limit.
 */
async function loadTranslationValuesForStore(
  db: CommerceDatabase,
  storeId: string,
  locale: string,
  entityType: TranslationEntityType,
  entityIds: readonly string[]
): Promise<Map<string, string>> {
  const values = new Map<string, string>();
  const ids = Array.from(new Set(entityIds));

  for (const part of chunk(ids)) {
    const rows = await db
      .select({
        entityId: translation.entityId,
        field: translation.field,
        value: translation.value,
      })
      .from(translation)
      .where(
        and(
          eq(translation.storeId, storeId),
          eq(translation.locale, locale),
          eq(translation.entityType, entityType),
          inArray(translation.entityId, part)
        )
      );

    for (const row of rows) {
      values.set(`${row.entityId}:${row.field}`, row.value);
    }
  }

  return values;
}

function parseTranslationInput(input: TranslationRequest): {
  entityType: TranslationEntityType;
  entityId: string;
  locale: string;
  translations: Partial<Record<TranslationField, string>>;
} {
  assertRequestObject(input);
  const entityType = optionalEnum(
    input,
    "entity_type",
    TRANSLATION_ENTITY_TYPES
  );
  if (!entityType) {
    throw new CommerceError(
      "invalid_data",
      `entity_type must be one of: ${TRANSLATION_ENTITY_TYPES.join(", ")}`
    );
  }

  const raw = input.translations;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new CommerceError(
      "invalid_data",
      "translations must be an object of field: value"
    );
  }

  const allowed = ALLOWED_FIELDS[entityType];
  const translations: Partial<Record<TranslationField, string>> = {};
  for (const field of Object.keys(raw)) {
    if (!isTranslationField(field) || !allowed.includes(field)) {
      throw new CommerceError(
        "invalid_data",
        `Unsupported translation field "${field}" for ${entityType}; allowed: ${allowed.join(", ")}`
      );
    }
    const value = raw[field];
    if (typeof value !== "string") {
      throw new CommerceError(
        "invalid_data",
        `translations.${field} must be a string`
      );
    }
    translations[field] = value;
  }

  if (Object.keys(translations).length === 0) {
    throw new CommerceError(
      "invalid_data",
      "translations must contain at least one field"
    );
  }

  return {
    entityType,
    entityId: requiredString(input, "entity_id", { maxLength: 64 }),
    locale: requiredString(input, "locale", { maxLength: 20 }),
    translations,
  };
}

function isTranslationField(field: string): field is TranslationField {
  return (TRANSLATION_FIELDS as readonly string[]).includes(field);
}
