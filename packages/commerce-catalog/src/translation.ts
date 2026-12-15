import { and, asc, eq, inArray } from "drizzle-orm";
import {
  chunk,
  CommerceError,
  ID_PREFIX,
  newId,
  toTranslationDTO,
  translation,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type {
  TranslationEntityType,
  TranslationField,
  ProductCategoryDTO,
  ProductCollectionDTO,
  ProductDTO,
  TranslationDTO,
} from "@edgecart/contract";
import { TRANSLATION_FIELDS } from "@edgecart/contract";
import type { TranslationInput } from "@edgecart/api-schemas";
import { buildProductSearchDocStatements } from "./catalog/search";

const MAX_TRANSLATION_LOCALE_LENGTH = 20;

/**
 * Trims and validates a translation locale with the same constraints as the
 * HTTP translation schema (non-empty, at most 20 characters). Locales keep
 * their existing case/format instead of using store-locale BCP-47
 * canonicalization, so stored rows and HTTP behavior stay compatible.
 */
function normalizeTranslationLocale(locale: string): string {
  const trimmed = locale.trim();
  if (!trimmed || trimmed.length > MAX_TRANSLATION_LOCALE_LENGTH) {
    throw new CommerceError(
      "invalid_data",
      "Translation locale must be a non-empty string of at most 20 characters"
    );
  }
  return trimmed;
}

function normalizeOptionalLocale(
  locale: string | undefined
): string | undefined {
  return locale?.trim() || undefined;
}

export async function upsertTranslationsForStore(
  db: CommerceDatabase,
  storeId: string,
  input: TranslationInput
): Promise<TranslationDTO[]> {
  const locale = normalizeTranslationLocale(input.locale);
  const statements: D1PreparedStatement[] = [];
  const now = Date.now();

  for (const field of Object.keys(input.translations)) {
    if (!isTranslationField(field)) {
      continue;
    }
    const value = input.translations[field];
    if (value === undefined) {
      continue;
    }
    statements.push(
      db.$client
        .prepare(
          `INSERT INTO translation (
             id, store_id, entity_type, entity_id, locale, field, value, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(store_id, entity_type, entity_id, locale, field)
           DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        )
        .bind(
          newId(ID_PREFIX.translation),
          storeId,
          input.entityType,
          input.entityId,
          locale,
          field,
          value,
          now
        )
    );
  }

  // Product search documents are maintained in the same D1 batch as the
  // translation rows so both commit or roll back together. The statements run
  // after the translation upserts and derive content from the live rows, so
  // concurrent field writes cannot produce a stale document.
  if (input.entityType === "product" && statements.length > 0) {
    statements.push(
      ...buildProductSearchDocStatements(db, storeId, input.entityId, locale)
    );
  }

  if (statements.length > 0) {
    await db.$client.batch(statements);
  }

  return await listTranslationsForStore(db, storeId, {
    entityType: input.entityType,
    entityId: input.entityId,
    locale,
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
  const locale = normalizeOptionalLocale(filters.locale);
  if (locale) {
    conditions.push(eq(translation.locale, locale));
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
    .select({
      id: translation.id,
      entityType: translation.entityType,
      entityId: translation.entityId,
      locale: translation.locale,
    })
    .from(translation)
    .where(
      and(eq(translation.id, id), eq(translation.storeId, storeId))
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Translation not found");
  }

  const statements: D1PreparedStatement[] = [
    db.$client
      .prepare("DELETE FROM translation WHERE id = ? AND store_id = ?")
      .bind(id, storeId),
  ];

  // The sync statements run after the delete statement in the same batch
  // and inspect the remaining live translation rows, so concurrent field
  // deletes converge (and remove the document once no fields remain).
  if (row.entityType === "product" && row.locale !== "") {
    statements.push(
      ...buildProductSearchDocStatements(db, storeId, row.entityId, row.locale)
    );
  }

  if (statements.length > 0) {
    await db.$client.batch(statements);
  }
}

export async function applyProductTranslationsForStore(
  db: CommerceDatabase,
  storeId: string,
  locale: string | undefined,
  products: ProductDTO[]
): Promise<ProductDTO[]> {
  const activeLocale = normalizeOptionalLocale(locale);
  if (!activeLocale || products.length === 0) {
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
    loadTranslationValuesForStore(
      db,
      storeId,
      activeLocale,
      "product",
      productIds
    ),
    loadTranslationValuesForStore(
      db,
      storeId,
      activeLocale,
      "product_variant",
      variantIds
    ),
    loadTranslationValuesForStore(
      db,
      storeId,
      activeLocale,
      "product_collection",
      collectionIds
    ),
    loadTranslationValuesForStore(
      db,
      storeId,
      activeLocale,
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
  const activeLocale = normalizeOptionalLocale(locale);
  if (!activeLocale || categories.length === 0) {
    return categories;
  }

  const values = await loadTranslationValuesForStore(
    db,
    storeId,
    activeLocale,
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
  const activeLocale = normalizeOptionalLocale(locale);
  if (!activeLocale || collections.length === 0) {
    return collections;
  }

  const values = await loadTranslationValuesForStore(
    db,
    storeId,
    activeLocale,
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

function isTranslationField(field: string): field is TranslationField {
  return (TRANSLATION_FIELDS as readonly string[]).includes(field);
}
