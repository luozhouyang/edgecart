import { and, asc, eq, inArray, or } from "drizzle-orm";
import { CommerceError } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import {
  expectObject,
  optionalEnum,
  requiredString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import type { ProductDTO } from "../dto/product";
import {
  toTranslationDTO,
  type TranslationDTO,
} from "../dto/translation";
import {
  TRANSLATION_ENTITY_TYPES,
  translation,
  type TranslationEntityType,
} from "../schema/translation";

const ALLOWED_FIELDS: Record<TranslationEntityType, string[]> = {
  product: ["title", "subtitle", "description", "handle"],
  product_variant: ["title"],
  product_collection: ["title"],
  product_category: ["name"],
};

export async function upsertTranslationsForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<TranslationDTO[]> {
  const input = parseTranslationInput(body);
  const statements: unknown[] = [];

  for (const [field, value] of Object.entries(input.translations)) {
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

  await db.batch(statements as never);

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

  const rows = await db
    .select()
    .from(translation)
    .where(
      and(
        eq(translation.storeId, storeId),
        eq(translation.locale, locale),
        or(
          and(
            eq(translation.entityType, "product"),
            inArray(translation.entityId, productIds)
          ),
          variantIds.length > 0
            ? and(
                eq(translation.entityType, "product_variant"),
                inArray(translation.entityId, variantIds)
              )
            : undefined
        )
      )
    );

  const byKey = new Map<string, string>();
  for (const row of rows) {
    byKey.set(`${row.entityType}:${row.entityId}:${row.field}`, row.value);
  }

  if (byKey.size === 0) {
    return products;
  }

  return products.map((product) => ({
    ...product,
    ...(byKey.has(`product:${product.id}:title`)
      ? { title: byKey.get(`product:${product.id}:title`)! }
      : {}),
    ...(byKey.has(`product:${product.id}:subtitle`)
      ? { subtitle: byKey.get(`product:${product.id}:subtitle`)! }
      : {}),
    ...(byKey.has(`product:${product.id}:description`)
      ? { description: byKey.get(`product:${product.id}:description`)! }
      : {}),
    ...(byKey.has(`product:${product.id}:handle`)
      ? { handle: byKey.get(`product:${product.id}:handle`)! }
      : {}),
    variants: product.variants.map((variant) => ({
      ...variant,
      ...(byKey.has(`product_variant:${variant.id}:title`)
        ? {
            title: byKey.get(
              `product_variant:${variant.id}:title`
            )!,
          }
        : {}),
    })),
  }));
}

function parseTranslationInput(input: unknown): {
  entityType: TranslationEntityType;
  entityId: string;
  locale: string;
  translations: Record<string, string>;
} {
  const body = expectObject(input);
  const entityType = optionalEnum(
    body,
    "entity_type",
    TRANSLATION_ENTITY_TYPES
  );
  if (!entityType) {
    throw new CommerceError(
      "invalid_data",
      `entity_type must be one of: ${TRANSLATION_ENTITY_TYPES.join(", ")}`
    );
  }

  const raw = body.translations;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new CommerceError(
      "invalid_data",
      "translations must be an object of field: value"
    );
  }

  const allowed = ALLOWED_FIELDS[entityType];
  const translations: Record<string, string> = {};
  for (const [field, value] of Object.entries(
    raw as Record<string, unknown>
  )) {
    if (!allowed.includes(field)) {
      throw new CommerceError(
        "invalid_data",
        `Unsupported translation field "${field}" for ${entityType}; allowed: ${allowed.join(", ")}`
      );
    }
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
    entityId: requiredString(body, "entity_id", { maxLength: 64 }),
    locale: requiredString(body, "locale", { maxLength: 20 }),
    translations,
  };
}
