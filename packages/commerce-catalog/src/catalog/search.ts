import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  product,
  productSearchDoc,
  translation,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";

const PRODUCT_SEARCH_FIELDS = [
  "title",
  "subtitle",
  "description",
  "handle",
] as const;

type ProductSearchField = (typeof PRODUCT_SEARCH_FIELDS)[number];

interface ProductSearchContent {
  title: string;
  subtitle: string;
  description: string;
  handle: string;
}

interface ProductSearchDocTarget {
  storeId: string;
  productId: string;
  locale: string;
}

interface BuildProductSearchDocOptions {
  /**
   * Translation values being written in the same batch as the document
   * rebuild. They overlay the translation rows already stored for the
   * product/locale so the document reflects the post-write state.
   */
  overrides?: Record<string, string | undefined>;
  /** Translation row being deleted in the same batch. */
  excludeTranslationId?: string;
}

interface ProductRowForSearch {
  id: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  handle: string;
  deletedAt: Date | number | null;
}

function isProductSearchField(field: string): field is ProductSearchField {
  return (PRODUCT_SEARCH_FIELDS as readonly string[]).includes(field);
}

function resolveLocalizedContent(
  base: {
    title: string;
    subtitle: string | null;
    description: string | null;
    handle: string;
  },
  overrides: Map<string, string>
): ProductSearchContent {
  return {
    title: overrides.has("title") ? overrides.get("title")! : base.title,
    subtitle: overrides.has("subtitle")
      ? overrides.get("subtitle")!
      : (base.subtitle ?? ""),
    description: overrides.has("description")
      ? overrides.get("description")!
      : (base.description ?? ""),
    handle: overrides.has("handle") ? overrides.get("handle")! : base.handle,
  };
}

function prepareStatement(
  db: CommerceDatabase,
  query: string,
  params: readonly unknown[] = []
): D1PreparedStatement {
  const statement = db.$client.prepare(query);
  return params.length > 0 ? statement.bind(...params) : statement;
}

/**
 * Removes the indexed terms for one document when a content row and an FTS
 * row both exist. The EXISTS guard is essential: contentless FTS5 'delete'
 * on a rowid that is not indexed corrupts the index, and a missing FTS row
 * must instead be repaired by the following insert.
 */
function buildFtsDeleteStatement(
  db: CommerceDatabase,
  target: ProductSearchDocTarget
): D1PreparedStatement {
  return prepareStatement(
    db,
    `INSERT INTO product_search_localized (
       product_search_localized, rowid, title, subtitle, description, handle
     )
     SELECT 'delete', d.id, c.title, c.subtitle, c.description, c.handle
     FROM product_search_doc d
     JOIN product_search_doc_content c ON c.rowid = d.id
     WHERE d.store_id = ?
       AND d.product_id = ?
       AND d.locale = ?
       AND EXISTS (
         SELECT 1 FROM product_search_localized f WHERE f.rowid = d.id
       )`,
    [target.storeId, target.productId, target.locale]
  );
}

export function buildProductSearchDocUpsertStatements(
  db: CommerceDatabase,
  target: ProductSearchDocTarget,
  content: ProductSearchContent
): D1PreparedStatement[] {
  const { storeId, productId, locale } = target;
  return [
    buildFtsDeleteStatement(db, target),
    // If the content row is missing but an FTS row still exists there is no
    // stored content with which to issue a valid FTS5 'delete'. Retire the
    // doc row so the next statements create a fresh doc id; the orphaned FTS
    // row can never join back to a document.
    prepareStatement(
      db,
      `DELETE FROM product_search_doc
       WHERE store_id = ?
         AND product_id = ?
         AND locale = ?
         AND NOT EXISTS (
           SELECT 1 FROM product_search_doc_content c
           WHERE c.rowid = product_search_doc.id
         )
         AND EXISTS (
           SELECT 1 FROM product_search_localized f
           WHERE f.rowid = product_search_doc.id
         )`,
      [storeId, productId, locale]
    ),
    prepareStatement(
      db,
      `INSERT INTO product_search_doc (store_id, product_id, locale)
       VALUES (?, ?, ?)
       ON CONFLICT DO NOTHING`,
      [storeId, productId, locale]
    ),
    prepareStatement(
      db,
      `INSERT INTO product_search_doc_content (
         rowid, title, subtitle, description, handle
       )
       SELECT d.id, ?, ?, ?, ?
       FROM product_search_doc d
       WHERE d.store_id = ?
         AND d.product_id = ?
         AND d.locale = ?
       ON CONFLICT(rowid) DO UPDATE SET
         title = excluded.title,
         subtitle = excluded.subtitle,
         description = excluded.description,
         handle = excluded.handle`,
      [
        content.title,
        content.subtitle,
        content.description,
        content.handle,
        storeId,
        productId,
        locale,
      ]
    ),
    prepareStatement(
      db,
      `INSERT INTO product_search_localized (
         rowid, title, subtitle, description, handle
       )
       SELECT d.id, c.title, c.subtitle, c.description, c.handle
       FROM product_search_doc d
       JOIN product_search_doc_content c ON c.rowid = d.id
       WHERE d.store_id = ?
         AND d.product_id = ?
         AND d.locale = ?`,
      [storeId, productId, locale]
    ),
  ];
}

export function buildProductSearchDocDeleteStatements(
  db: CommerceDatabase,
  target: ProductSearchDocTarget
): D1PreparedStatement[] {
  const { storeId, productId, locale } = target;
  return [
    buildFtsDeleteStatement(db, target),
    prepareStatement(
      db,
      `DELETE FROM product_search_doc_content
       WHERE rowid IN (
         SELECT id FROM product_search_doc
         WHERE store_id = ?
           AND product_id = ?
           AND locale = ?
       )`,
      [storeId, productId, locale]
    ),
    prepareStatement(
      db,
      `DELETE FROM product_search_doc
       WHERE store_id = ?
         AND product_id = ?
         AND locale = ?`,
      [storeId, productId, locale]
    ),
  ];
}

async function executeBatch(
  db: CommerceDatabase,
  statements: D1PreparedStatement[]
): Promise<void> {
  if (statements.length === 0) {
    return;
  }
  await db.$client.batch(statements);
}

const MAX_STATEMENTS_PER_BATCH = 40;

async function executeStatementGroups(
  db: CommerceDatabase,
  groups: D1PreparedStatement[][]
): Promise<void> {
  let pending: D1PreparedStatement[] = [];

  for (const group of groups) {
    if (group.length === 0) {
      continue;
    }
    if (
      pending.length > 0 &&
      pending.length + group.length > MAX_STATEMENTS_PER_BATCH
    ) {
      await executeBatch(db, pending);
      pending = [];
    }
    pending.push(...group);
  }

  await executeBatch(db, pending);
}

/**
 * Builds the statements that rebuild one product search document.
 *
 * - `locale === ""` rebuilds the base document from the product fields.
 * - Non-empty locales require the product to still exist (not hard-deleted
 *   and not soft-deleted) and at least one effective product translation
 *   field; otherwise the locale document is removed.
 *
 * The returned statements can be appended to a translation-write batch for
 * same-transaction maintenance.
 */
export async function buildProductSearchDocStatements(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  locale: string,
  options: BuildProductSearchDocOptions = {}
): Promise<D1PreparedStatement[]> {
  const target: ProductSearchDocTarget = { storeId, productId, locale };

  const [productRow] = await db
    .select({
      title: product.title,
      subtitle: product.subtitle,
      description: product.description,
      handle: product.handle,
      deletedAt: product.deletedAt,
    })
    .from(product)
    .where(and(eq(product.id, productId), eq(product.storeId, storeId)))
    .limit(1);

  if (locale === "") {
    if (!productRow) {
      return buildProductSearchDocDeleteStatements(db, target);
    }
    return buildProductSearchDocUpsertStatements(db, target, {
      title: productRow.title,
      subtitle: productRow.subtitle ?? "",
      description: productRow.description ?? "",
      handle: productRow.handle,
    });
  }

  if (!productRow || productRow.deletedAt !== null) {
    return buildProductSearchDocDeleteStatements(db, target);
  }

  const conditions = [
    eq(translation.storeId, storeId),
    eq(translation.entityType, "product"),
    eq(translation.entityId, productId),
    eq(translation.locale, locale),
  ];
  if (options.excludeTranslationId) {
    conditions.push(ne(translation.id, options.excludeTranslationId));
  }

  const rows = await db
    .select({ field: translation.field, value: translation.value })
    .from(translation)
    .where(and(...conditions));

  const overrides = new Map<string, string>();
  for (const row of rows) {
    if (isProductSearchField(row.field)) {
      overrides.set(row.field, row.value);
    }
  }
  if (options.overrides) {
    for (const [field, value] of Object.entries(options.overrides)) {
      if (value !== undefined && isProductSearchField(field)) {
        overrides.set(field, value);
      }
    }
  }

  if (overrides.size === 0) {
    return buildProductSearchDocDeleteStatements(db, target);
  }

  return buildProductSearchDocUpsertStatements(
    db,
    target,
    resolveLocalizedContent(productRow, overrides)
  );
}

/**
 * Rebuilds one product document for a locale (`""` rebuilds the base
 * document). Missing/deleted products or locales with no remaining product
 * translations remove the document instead.
 */
export async function rebuildProductSearchDoc(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  locale: string
): Promise<void> {
  const statements = await buildProductSearchDocStatements(
    db,
    storeId,
    productId,
    locale
  );
  await executeBatch(db, statements);
}

/**
 * Rebuilds every locale document for a product from its translation rows.
 * Any locale document that no longer has a matching translation locale is
 * removed. Base documents (`locale = ""`) are left to product triggers.
 */
export async function rebuildProductLocaleSearchDocs(
  db: CommerceDatabase,
  storeId: string,
  productId: string
): Promise<void> {
  const translationLocales = await db.all<{ locale: string }>(sql`
    SELECT DISTINCT locale FROM translation
    WHERE store_id = ${storeId}
      AND entity_type = 'product'
      AND entity_id = ${productId}
      AND locale <> ''
  `);

  const existingDocs = await db
    .select({ locale: productSearchDoc.locale })
    .from(productSearchDoc)
    .where(
      and(
        eq(productSearchDoc.storeId, storeId),
        eq(productSearchDoc.productId, productId),
        ne(productSearchDoc.locale, "")
      )
    );

  const locales = new Set<string>();
  for (const row of translationLocales) {
    locales.add(row.locale);
  }
  for (const row of existingDocs) {
    locales.add(row.locale);
  }

  const groups: D1PreparedStatement[][] = [];
  for (const locale of Array.from(locales).sort()) {
    groups.push(
      await buildProductSearchDocStatements(db, storeId, productId, locale)
    );
  }

  await executeStatementGroups(db, groups);
}

/**
 * Admin rebuild for a store.
 *
 * - Full rebuild (no `options.locale`): rebuilds every base document for the
 *   store's products and every locale document for active products with
 *   effective translations, removing stale locale documents.
 * - Locale-scoped rebuild (`options.locale` non-empty): rebuilds only that
 *   locale's documents and removes stale documents for that locale.
 *
 * Counts: `products` is the number of base documents rebuilt on a full
 * rebuild, or the number of products with a rebuilt locale document on a
 * locale-scoped rebuild. `locales` is the number of locale documents rebuilt
 * or removed.
 *
 * Existing FTS rows are removed with their stored content before rewriting;
 * rows whose FTS entry is missing are repaired by inserting the new terms
 * without issuing an invalid delete command.
 */
export async function rebuildAllProductSearchDocsForStore(
  db: CommerceDatabase,
  storeId: string,
  options: { locale?: string } = {}
): Promise<{ products: number; locales: number }> {
  const targetLocale = options.locale?.trim() || undefined;

  const productRows: ProductRowForSearch[] = await db
    .select({
      id: product.id,
      title: product.title,
      subtitle: product.subtitle,
      description: product.description,
      handle: product.handle,
      deletedAt: product.deletedAt,
    })
    .from(product)
    .where(eq(product.storeId, storeId))
    .orderBy(asc(product.id));

  const productById = new Map(productRows.map((row) => [row.id, row]));

  if (targetLocale) {
    const translationRows = await db
      .select({
        entityId: translation.entityId,
        field: translation.field,
        value: translation.value,
      })
      .from(translation)
      .where(
        and(
          eq(translation.storeId, storeId),
          eq(translation.entityType, "product"),
          eq(translation.locale, targetLocale),
          inArray(translation.field, [...PRODUCT_SEARCH_FIELDS])
        )
      );

    const overridesByProduct = new Map<string, Map<string, string>>();
    for (const row of translationRows) {
      if (!isProductSearchField(row.field)) {
        continue;
      }
      let overrides = overridesByProduct.get(row.entityId);
      if (!overrides) {
        overrides = new Map<string, string>();
        overridesByProduct.set(row.entityId, overrides);
      }
      overrides.set(row.field, row.value);
    }

    const groups: D1PreparedStatement[][] = [];
    const rebuiltProductIds = new Set<string>();
    let products = 0;
    let locales = 0;

    for (const [productId, overrides] of overridesByProduct) {
      const productRow = productById.get(productId);
      if (!productRow || productRow.deletedAt !== null || overrides.size === 0) {
        continue;
      }
      groups.push(
        buildProductSearchDocUpsertStatements(
          db,
          { storeId, productId, locale: targetLocale },
          resolveLocalizedContent(productRow, overrides)
        )
      );
      rebuiltProductIds.add(productId);
      products += 1;
      locales += 1;
    }

    const existingDocs = await db
      .select({
        productId: productSearchDoc.productId,
        locale: productSearchDoc.locale,
      })
      .from(productSearchDoc)
      .where(
        and(
          eq(productSearchDoc.storeId, storeId),
          eq(productSearchDoc.locale, targetLocale)
        )
      );

    for (const doc of existingDocs) {
      if (rebuiltProductIds.has(doc.productId)) {
        continue;
      }
      groups.push(
        buildProductSearchDocDeleteStatements(db, {
          storeId,
          productId: doc.productId,
          locale: doc.locale,
        })
      );
      locales += 1;
    }

    await executeStatementGroups(db, groups);
    return { products, locales };
  }

  const groups: D1PreparedStatement[][] = [];

  for (const productRow of productRows) {
    groups.push(
      buildProductSearchDocUpsertStatements(
        db,
        { storeId, productId: productRow.id, locale: "" },
        {
          title: productRow.title,
          subtitle: productRow.subtitle ?? "",
          description: productRow.description ?? "",
          handle: productRow.handle,
        }
      )
    );
  }
  const products = productRows.length;

  const translationRows = await db
    .select({
      entityId: translation.entityId,
      locale: translation.locale,
      field: translation.field,
      value: translation.value,
    })
    .from(translation)
    .where(
      and(
        eq(translation.storeId, storeId),
        eq(translation.entityType, "product"),
        ne(translation.locale, ""),
        inArray(translation.field, [...PRODUCT_SEARCH_FIELDS])
      )
    );

  const docKey = (productId: string, locale: string) =>
    `${productId}\u0000${locale}`;
  const overridesByDoc = new Map<
    string,
    { productId: string; locale: string; overrides: Map<string, string> }
  >();

  for (const row of translationRows) {
    if (!isProductSearchField(row.field)) {
      continue;
    }
    const productRow = productById.get(row.entityId);
    if (!productRow || productRow.deletedAt !== null) {
      continue;
    }
    const key = docKey(row.entityId, row.locale);
    let entry = overridesByDoc.get(key);
    if (!entry) {
      entry = {
        productId: row.entityId,
        locale: row.locale,
        overrides: new Map<string, string>(),
      };
      overridesByDoc.set(key, entry);
    }
    entry.overrides.set(row.field, row.value);
  }

  const rebuiltDocs = new Set<string>();
  let locales = 0;

  for (const entry of overridesByDoc.values()) {
    if (entry.overrides.size === 0) {
      continue;
    }
    const productRow = productById.get(entry.productId)!;
    groups.push(
      buildProductSearchDocUpsertStatements(
        db,
        {
          storeId,
          productId: entry.productId,
          locale: entry.locale,
        },
        resolveLocalizedContent(productRow, entry.overrides)
      )
    );
    rebuiltDocs.add(docKey(entry.productId, entry.locale));
    locales += 1;
  }

  const existingLocaleDocs = await db
    .select({
      productId: productSearchDoc.productId,
      locale: productSearchDoc.locale,
    })
    .from(productSearchDoc)
    .where(
      and(
        eq(productSearchDoc.storeId, storeId),
        ne(productSearchDoc.locale, "")
      )
    );

  for (const doc of existingLocaleDocs) {
    if (rebuiltDocs.has(docKey(doc.productId, doc.locale))) {
      continue;
    }
    groups.push(
      buildProductSearchDocDeleteStatements(db, {
        storeId,
        productId: doc.productId,
        locale: doc.locale,
      })
    );
    locales += 1;
  }

  await executeStatementGroups(db, groups);
  return { products, locales };
}
