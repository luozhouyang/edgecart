import { sql } from "drizzle-orm";
import { CommerceError } from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";

const MAX_STATEMENTS_PER_BATCH = 40;
const REBUILD_PAGE_SIZE = 100;

interface ProductSearchDocTarget {
  storeId: string;
  productId: string;
  locale: string;
}

interface ProductLocaleCursor {
  productId: string;
  locale: string;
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

/**
 * If the content row is missing but an FTS row still exists there is no
 * stored content with which to issue a valid FTS5 'delete'. Retire the doc
 * row so a later insert in the same batch creates a fresh doc id; the
 * orphaned FTS row can never join back to a live document.
 */
function buildRetireBrokenDocStatement(
  db: CommerceDatabase,
  target: ProductSearchDocTarget
): D1PreparedStatement {
  return prepareStatement(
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
    [target.storeId, target.productId, target.locale]
  );
}

function buildBaseProductSearchDocStatements(
  db: CommerceDatabase,
  storeId: string,
  productId: string
): D1PreparedStatement[] {
  const target = { storeId, productId, locale: "" };
  return [
    buildFtsDeleteStatement(db, target),
    buildRetireBrokenDocStatement(db, target),
    // Base docs exist for every product row, including soft-deleted products
    // (queries filter deleted_at), matching the 0047 trigger invariant.
    prepareStatement(
      db,
      `INSERT INTO product_search_doc (store_id, product_id, locale)
       SELECT ?, ?, ''
       WHERE EXISTS (
         SELECT 1 FROM product p
         WHERE p.id = ? AND p.store_id = ?
       )
       ON CONFLICT DO NOTHING`,
      [storeId, productId, productId, storeId]
    ),
    prepareStatement(
      db,
      `INSERT INTO product_search_doc_content (
         rowid, title, subtitle, description, handle
       )
       SELECT d.id, p.title, COALESCE(p.subtitle, ''),
         COALESCE(p.description, ''), p.handle
       FROM product_search_doc d
       JOIN product p ON p.id = d.product_id AND p.store_id = d.store_id
       WHERE d.store_id = ? AND d.product_id = ? AND d.locale = ''
       ON CONFLICT(rowid) DO UPDATE SET
         title = excluded.title,
         subtitle = excluded.subtitle,
         description = excluded.description,
         handle = excluded.handle`,
      [storeId, productId]
    ),
    prepareStatement(
      db,
      `DELETE FROM product_search_doc_content
       WHERE rowid IN (
         SELECT d.id FROM product_search_doc d
         WHERE d.store_id = ? AND d.product_id = ? AND d.locale = ''
           AND NOT EXISTS (
             SELECT 1 FROM product p
             WHERE p.id = d.product_id AND p.store_id = d.store_id
           )
       )`,
      [storeId, productId]
    ),
    prepareStatement(
      db,
      `DELETE FROM product_search_doc
       WHERE store_id = ? AND product_id = ? AND locale = ''
         AND NOT EXISTS (
           SELECT 1 FROM product p
           WHERE p.id = product_search_doc.product_id
             AND p.store_id = product_search_doc.store_id
         )`,
      [storeId, productId]
    ),
    prepareStatement(
      db,
      `INSERT INTO product_search_localized (
         rowid, title, subtitle, description, handle
       )
       SELECT d.id, c.title, c.subtitle, c.description, c.handle
       FROM product_search_doc d
       JOIN product_search_doc_content c ON c.rowid = d.id
       JOIN product p ON p.id = d.product_id AND p.store_id = d.store_id
       WHERE d.store_id = ? AND d.product_id = ? AND d.locale = ''`,
      [storeId, productId]
    ),
  ];
}

function buildLocalizedProductSearchDocStatements(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  locale: string
): D1PreparedStatement[] {
  const target = { storeId, productId, locale };
  return [
    buildFtsDeleteStatement(db, target),
    buildRetireBrokenDocStatement(db, target),
    // Only active products with at least one effective search translation
    // field should own a locale document.
    prepareStatement(
      db,
      `INSERT INTO product_search_doc (store_id, product_id, locale)
       SELECT ?, ?, ?
       WHERE EXISTS (
         SELECT 1 FROM product p
         WHERE p.id = ? AND p.store_id = ? AND p.deleted_at IS NULL
       )
       AND EXISTS (
         SELECT 1 FROM translation t
         WHERE t.store_id = ?
           AND t.entity_type = 'product'
           AND t.entity_id = ?
           AND t.locale = ?
           AND t.field IN ('title', 'subtitle', 'description', 'handle')
       )
       ON CONFLICT DO NOTHING`,
      [
        storeId,
        productId,
        locale,
        productId,
        storeId,
        storeId,
        productId,
        locale,
      ]
    ),
    // Content is derived inside the transaction from the live translation
    // rows and product row, so concurrent translation/product writes that
    // commit before this batch still produce the final correct document.
    prepareStatement(
      db,
      `INSERT INTO product_search_doc_content (
         rowid, title, subtitle, description, handle
       )
       SELECT d.id,
         COALESCE((
           SELECT t.value FROM translation t
           WHERE t.store_id = d.store_id
             AND t.entity_type = 'product'
             AND t.entity_id = d.product_id
             AND t.locale = d.locale
             AND t.field = 'title'
         ), p.title),
         COALESCE((
           SELECT t.value FROM translation t
           WHERE t.store_id = d.store_id
             AND t.entity_type = 'product'
             AND t.entity_id = d.product_id
             AND t.locale = d.locale
             AND t.field = 'subtitle'
         ), COALESCE(p.subtitle, '')),
         COALESCE((
           SELECT t.value FROM translation t
           WHERE t.store_id = d.store_id
             AND t.entity_type = 'product'
             AND t.entity_id = d.product_id
             AND t.locale = d.locale
             AND t.field = 'description'
         ), COALESCE(p.description, '')),
         COALESCE((
           SELECT t.value FROM translation t
           WHERE t.store_id = d.store_id
             AND t.entity_type = 'product'
             AND t.entity_id = d.product_id
             AND t.locale = d.locale
             AND t.field = 'handle'
         ), p.handle)
       FROM product_search_doc d
       JOIN product p ON p.id = d.product_id AND p.store_id = d.store_id
       WHERE d.store_id = ? AND d.product_id = ? AND d.locale = ?
         AND p.deleted_at IS NULL
         AND EXISTS (
           SELECT 1 FROM translation t
           WHERE t.store_id = d.store_id
             AND t.entity_type = 'product'
             AND t.entity_id = d.product_id
             AND t.locale = d.locale
             AND t.field IN ('title', 'subtitle', 'description', 'handle')
         )
       ON CONFLICT(rowid) DO UPDATE SET
         title = excluded.title,
         subtitle = excluded.subtitle,
         description = excluded.description,
         handle = excluded.handle`,
      [storeId, productId, locale]
    ),
    prepareStatement(
      db,
      `DELETE FROM product_search_doc_content
       WHERE rowid IN (
         SELECT d.id FROM product_search_doc d
         WHERE d.store_id = ? AND d.product_id = ? AND d.locale = ?
           AND (
             NOT EXISTS (
               SELECT 1 FROM product p
               WHERE p.id = d.product_id
                 AND p.store_id = d.store_id
                 AND p.deleted_at IS NULL
             )
             OR NOT EXISTS (
               SELECT 1 FROM translation t
               WHERE t.store_id = d.store_id
                 AND t.entity_type = 'product'
                 AND t.entity_id = d.product_id
                 AND t.locale = d.locale
                 AND t.field IN ('title', 'subtitle', 'description', 'handle')
             )
           )
       )`,
      [storeId, productId, locale]
    ),
    prepareStatement(
      db,
      `DELETE FROM product_search_doc
       WHERE store_id = ? AND product_id = ? AND locale = ?
         AND (
           NOT EXISTS (
             SELECT 1 FROM product p
             WHERE p.id = product_search_doc.product_id
               AND p.store_id = product_search_doc.store_id
               AND p.deleted_at IS NULL
           )
           OR NOT EXISTS (
             SELECT 1 FROM translation t
             WHERE t.store_id = product_search_doc.store_id
               AND t.entity_type = 'product'
               AND t.entity_id = product_search_doc.product_id
               AND t.locale = product_search_doc.locale
               AND t.field IN ('title', 'subtitle', 'description', 'handle')
           )
         )`,
      [storeId, productId, locale]
    ),
    prepareStatement(
      db,
      `INSERT INTO product_search_localized (
         rowid, title, subtitle, description, handle
       )
       SELECT d.id, c.title, c.subtitle, c.description, c.handle
       FROM product_search_doc d
       JOIN product_search_doc_content c ON c.rowid = d.id
       JOIN product p ON p.id = d.product_id AND p.store_id = d.store_id
       WHERE d.store_id = ? AND d.product_id = ? AND d.locale = ?
         AND p.deleted_at IS NULL
         AND EXISTS (
           SELECT 1 FROM translation t
           WHERE t.store_id = d.store_id
             AND t.entity_type = 'product'
             AND t.entity_id = d.product_id
             AND t.locale = d.locale
             AND t.field IN ('title', 'subtitle', 'description', 'handle')
         )`,
      [storeId, productId, locale]
    ),
  ];
}

/**
 * Builds the SQL-driven statements that synchronize one product search
 * document with the current product and translation rows.
 *
 * - `locale === ""` synchronizes the base document from the product fields.
 * - Non-empty locales create/refresh the document when the product is active
 *   and has at least one effective `title/subtitle/description/handle`
 *   translation, or remove the document when the product is missing/deleted
 *   or no translations remain.
 *
 * All existence/content checks happen inside the SQL statements at execution
 * time. Callers can therefore build the statements before a write and append
 * them to the write's D1 batch; they will still read the post-write live
 * state. The returned group is self-contained and safe to run idempotently.
 */
export function buildProductSearchDocStatements(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  locale: string
): D1PreparedStatement[] {
  return locale === ""
    ? buildBaseProductSearchDocStatements(db, storeId, productId)
    : buildLocalizedProductSearchDocStatements(
        db,
        storeId,
        productId,
        locale
      );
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

/**
 * Flushes a stream of per-document statement groups in bounded D1 batches.
 * A group is never split across batches, and a group smaller than the limit
 * never causes an oversized batch.
 */
class ProductSearchBatchWriter {
  private pending: D1PreparedStatement[] = [];

  constructor(private readonly db: CommerceDatabase) {}

  async addGroup(statements: D1PreparedStatement[]): Promise<void> {
    if (statements.length === 0) {
      return;
    }
    if (
      this.pending.length > 0 &&
      this.pending.length + statements.length > MAX_STATEMENTS_PER_BATCH
    ) {
      await this.flush();
    }
    this.pending.push(...statements);
    if (this.pending.length >= MAX_STATEMENTS_PER_BATCH) {
      await this.flush();
    }
  }

  async flush(): Promise<void> {
    if (this.pending.length === 0) {
      return;
    }
    const statements = this.pending;
    this.pending = [];
    await executeBatch(this.db, statements);
  }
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
  const statements = buildProductSearchDocStatements(
    db,
    storeId,
    productId,
    locale
  );
  await executeBatch(db, statements);
}

/**
 * Builds the SQL-driven statements that synchronize every non-empty locale
 * document for one product from the live translation and product rows.
 *
 * The statements are self-contained and inspect live state at execution time,
 * so callers can append them after a product UPDATE/restore in the same D1
 * batch. Ordering is significant:
 *
 * 1. Delete old FTS terms for every existing locale document that has stored
 *    content and an FTS row (guarded so missing FTS rows are repaired).
 * 2. Retire locale docs whose content row is missing but whose FTS row still
 *    exists; a fresh doc id is allocated below and the stale terms can never
 *    join back to a live document.
 * 3. Create missing locale docs for active products with at least one
 *    effective translation field.
 * 4. Upsert content for live locale docs from the current translation rows
 *    with base product fields as fallback.
 * 5. Remove content and doc rows for locales that no longer have an active
 *    product and translation rows.
 * 6. Insert FTS rows for the live locale documents.
 *
 * Base documents (`locale = ""`) are left to the product triggers.
 */
export function buildProductLocaleSearchDocStatements(
  db: CommerceDatabase,
  storeId: string,
  productId: string
): D1PreparedStatement[] {
  const activeTranslationExists = `EXISTS (
    SELECT 1 FROM translation t
    WHERE t.store_id = d.store_id
      AND t.entity_type = 'product'
      AND t.entity_id = d.product_id
      AND t.locale = d.locale
      AND t.field IN ('title', 'subtitle', 'description', 'handle')
  )`;

  return [
    prepareStatement(
      db,
      `INSERT INTO product_search_localized (
         product_search_localized, rowid, title, subtitle, description, handle
       )
       SELECT 'delete', d.id, c.title, c.subtitle, c.description, c.handle
       FROM product_search_doc d
       JOIN product_search_doc_content c ON c.rowid = d.id
       WHERE d.store_id = ?
         AND d.product_id = ?
         AND d.locale <> ''
         AND EXISTS (
           SELECT 1 FROM product_search_localized f WHERE f.rowid = d.id
         )`,
      [storeId, productId]
    ),
    prepareStatement(
      db,
      `DELETE FROM product_search_doc
       WHERE store_id = ?
         AND product_id = ?
         AND locale <> ''
         AND NOT EXISTS (
           SELECT 1 FROM product_search_doc_content c
           WHERE c.rowid = product_search_doc.id
         )
         AND EXISTS (
           SELECT 1 FROM product_search_localized f
           WHERE f.rowid = product_search_doc.id
         )`,
      [storeId, productId]
    ),
    prepareStatement(
      db,
      `INSERT INTO product_search_doc (store_id, product_id, locale)
       SELECT DISTINCT ?, ?, t.locale
       FROM translation t
       JOIN product p ON p.id = t.entity_id AND p.store_id = t.store_id
       WHERE t.store_id = ?
         AND t.entity_type = 'product'
         AND t.entity_id = ?
         AND t.locale <> ''
         AND t.field IN ('title', 'subtitle', 'description', 'handle')
         AND p.deleted_at IS NULL
       ON CONFLICT DO NOTHING`,
      [storeId, productId, storeId, productId]
    ),
    prepareStatement(
      db,
      `INSERT INTO product_search_doc_content (
         rowid, title, subtitle, description, handle
       )
       SELECT d.id,
         COALESCE((
           SELECT t.value FROM translation t
           WHERE t.store_id = d.store_id
             AND t.entity_type = 'product'
             AND t.entity_id = d.product_id
             AND t.locale = d.locale
             AND t.field = 'title'
         ), p.title),
         COALESCE((
           SELECT t.value FROM translation t
           WHERE t.store_id = d.store_id
             AND t.entity_type = 'product'
             AND t.entity_id = d.product_id
             AND t.locale = d.locale
             AND t.field = 'subtitle'
         ), COALESCE(p.subtitle, '')),
         COALESCE((
           SELECT t.value FROM translation t
           WHERE t.store_id = d.store_id
             AND t.entity_type = 'product'
             AND t.entity_id = d.product_id
             AND t.locale = d.locale
             AND t.field = 'description'
         ), COALESCE(p.description, '')),
         COALESCE((
           SELECT t.value FROM translation t
           WHERE t.store_id = d.store_id
             AND t.entity_type = 'product'
             AND t.entity_id = d.product_id
             AND t.locale = d.locale
             AND t.field = 'handle'
         ), p.handle)
       FROM product_search_doc d
       JOIN product p ON p.id = d.product_id AND p.store_id = d.store_id
       WHERE d.store_id = ? AND d.product_id = ? AND d.locale <> ''
         AND p.deleted_at IS NULL
         AND ${activeTranslationExists}
       ON CONFLICT(rowid) DO UPDATE SET
         title = excluded.title,
         subtitle = excluded.subtitle,
         description = excluded.description,
         handle = excluded.handle`,
      [storeId, productId]
    ),
    prepareStatement(
      db,
      `DELETE FROM product_search_doc_content
       WHERE rowid IN (
         SELECT d.id FROM product_search_doc d
         WHERE d.store_id = ? AND d.product_id = ? AND d.locale <> ''
           AND (
             NOT EXISTS (
               SELECT 1 FROM product p
               WHERE p.id = d.product_id
                 AND p.store_id = d.store_id
                 AND p.deleted_at IS NULL
             )
             OR NOT ${activeTranslationExists}
           )
       )`,
      [storeId, productId]
    ),
    prepareStatement(
      db,
      `DELETE FROM product_search_doc
       WHERE store_id = ? AND product_id = ? AND locale <> ''
         AND (
           NOT EXISTS (
             SELECT 1 FROM product p
             WHERE p.id = product_search_doc.product_id
               AND p.store_id = product_search_doc.store_id
               AND p.deleted_at IS NULL
           )
           OR NOT EXISTS (
             SELECT 1 FROM translation t
             WHERE t.store_id = product_search_doc.store_id
               AND t.entity_type = 'product'
               AND t.entity_id = product_search_doc.product_id
               AND t.locale = product_search_doc.locale
               AND t.field IN ('title', 'subtitle', 'description', 'handle')
           )
         )`,
      [storeId, productId]
    ),
    prepareStatement(
      db,
      `INSERT INTO product_search_localized (
         rowid, title, subtitle, description, handle
       )
       SELECT d.id, c.title, c.subtitle, c.description, c.handle
       FROM product_search_doc d
       JOIN product_search_doc_content c ON c.rowid = d.id
       JOIN product p ON p.id = d.product_id AND p.store_id = d.store_id
       WHERE d.store_id = ? AND d.product_id = ? AND d.locale <> ''
         AND p.deleted_at IS NULL
         AND ${activeTranslationExists}`,
      [storeId, productId]
    ),
  ];
}

/**
 * Rebuilds every locale document for a product from its translation rows in
 * one atomic batch. Any locale document that no longer has a matching
 * translation locale is removed. Base documents (`locale = ""`) are left to
 * product triggers.
 */
export async function rebuildProductLocaleSearchDocs(
  db: CommerceDatabase,
  storeId: string,
  productId: string
): Promise<void> {
  await executeBatch(
    db,
    buildProductLocaleSearchDocStatements(db, storeId, productId)
  );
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
 *
 * A full-store rebuild is intentionally flushed in bounded D1 batches
 * (40 statements max, one complete document group per batch boundary) and is
 * not globally atomic across the whole store. It is idempotent: every
 * document group computes existence/content from live rows, so retrying after
 * a failure or interruption converges to the correct index.
 */
export async function rebuildAllProductSearchDocsForStore(
  db: CommerceDatabase,
  storeId: string,
  options: { locale?: string } = {}
): Promise<{ products: number; locales: number }> {
  const trimmedLocale = options.locale?.trim();
  if (options.locale !== undefined && trimmedLocale === "") {
    throw new CommerceError("invalid_data", "Locale must not be blank");
  }
  const targetLocale = trimmedLocale || undefined;
  const writer = new ProductSearchBatchWriter(db);
  let products = 0;
  let locales = 0;

  if (targetLocale) {
    let cursor: ProductLocaleCursor = { productId: "", locale: "" };

    while (true) {
      const rows = await db.all<{ productId: string; locale: string }>(sql`
        SELECT DISTINCT t.entity_id AS productId, t.locale AS locale
        FROM translation t
        JOIN product p ON p.id = t.entity_id AND p.store_id = t.store_id
        WHERE t.store_id = ${storeId}
          AND t.entity_type = 'product'
          AND t.locale = ${targetLocale}
          AND t.field IN ('title', 'subtitle', 'description', 'handle')
          AND p.deleted_at IS NULL
          AND (t.entity_id, t.locale) > (${cursor.productId}, ${cursor.locale})
        ORDER BY t.entity_id, t.locale
        LIMIT ${REBUILD_PAGE_SIZE}
      `);

      if (rows.length === 0) {
        break;
      }
      for (const row of rows) {
        await writer.addGroup(
          buildProductSearchDocStatements(db, storeId, row.productId, row.locale)
        );
        products += 1;
        locales += 1;
      }
      const last = rows[rows.length - 1]!;
      cursor = { productId: last.productId, locale: last.locale };
      if (rows.length < REBUILD_PAGE_SIZE) {
        break;
      }
    }

    cursor = { productId: "", locale: "" };
    while (true) {
      const rows = await db.all<{ productId: string; locale: string }>(sql`
        SELECT d.product_id AS productId, d.locale AS locale
        FROM product_search_doc d
        WHERE d.store_id = ${storeId}
          AND d.locale = ${targetLocale}
          AND (
            NOT EXISTS (
              SELECT 1 FROM product p
              WHERE p.id = d.product_id
                AND p.store_id = d.store_id
                AND p.deleted_at IS NULL
            )
            OR NOT EXISTS (
              SELECT 1 FROM translation t
              WHERE t.store_id = d.store_id
                AND t.entity_type = 'product'
                AND t.entity_id = d.product_id
                AND t.locale = d.locale
                AND t.field IN ('title', 'subtitle', 'description', 'handle')
            )
          )
          AND (d.product_id, d.locale) > (${cursor.productId}, ${cursor.locale})
        ORDER BY d.product_id, d.locale
        LIMIT ${REBUILD_PAGE_SIZE}
      `);

      if (rows.length === 0) {
        break;
      }
      for (const row of rows) {
        await writer.addGroup(
          buildProductSearchDocStatements(db, storeId, row.productId, row.locale)
        );
        locales += 1;
      }
      const last = rows[rows.length - 1]!;
      cursor = { productId: last.productId, locale: last.locale };
      if (rows.length < REBUILD_PAGE_SIZE) {
        break;
      }
    }

    await writer.flush();
    return { products, locales };
  }

  let productCursor = "";
  while (true) {
    const rows = await db.all<{ id: string }>(sql`
      SELECT id FROM product
      WHERE store_id = ${storeId}
        AND id > ${productCursor}
      ORDER BY id
      LIMIT ${REBUILD_PAGE_SIZE}
    `);

    if (rows.length === 0) {
      break;
    }
    for (const row of rows) {
      await writer.addGroup(
        buildProductSearchDocStatements(db, storeId, row.id, "")
      );
      products += 1;
    }
    productCursor = rows[rows.length - 1]!.id;
    if (rows.length < REBUILD_PAGE_SIZE) {
      break;
    }
  }

  let localeCursor: ProductLocaleCursor = { productId: "", locale: "" };
  while (true) {
    const rows = await db.all<{ productId: string; locale: string }>(sql`
      SELECT DISTINCT t.entity_id AS productId, t.locale AS locale
      FROM translation t
      JOIN product p ON p.id = t.entity_id AND p.store_id = t.store_id
      WHERE t.store_id = ${storeId}
        AND t.entity_type = 'product'
        AND t.locale <> ''
        AND t.field IN ('title', 'subtitle', 'description', 'handle')
        AND p.deleted_at IS NULL
        AND (t.entity_id, t.locale) > (${localeCursor.productId}, ${localeCursor.locale})
      ORDER BY t.entity_id, t.locale
      LIMIT ${REBUILD_PAGE_SIZE}
    `);

    if (rows.length === 0) {
      break;
    }
    for (const row of rows) {
      await writer.addGroup(
        buildProductSearchDocStatements(db, storeId, row.productId, row.locale)
      );
      locales += 1;
    }
    const last = rows[rows.length - 1]!;
    localeCursor = { productId: last.productId, locale: last.locale };
    if (rows.length < REBUILD_PAGE_SIZE) {
      break;
    }
  }

  localeCursor = { productId: "", locale: "" };
  while (true) {
    const rows = await db.all<{ productId: string; locale: string }>(sql`
      SELECT d.product_id AS productId, d.locale AS locale
      FROM product_search_doc d
      WHERE d.store_id = ${storeId}
        AND d.locale <> ''
        AND (
          NOT EXISTS (
            SELECT 1 FROM product p
            WHERE p.id = d.product_id
              AND p.store_id = d.store_id
              AND p.deleted_at IS NULL
          )
          OR NOT EXISTS (
            SELECT 1 FROM translation t
            WHERE t.store_id = d.store_id
              AND t.entity_type = 'product'
              AND t.entity_id = d.product_id
              AND t.locale = d.locale
              AND t.field IN ('title', 'subtitle', 'description', 'handle')
          )
        )
        AND (d.product_id, d.locale) > (${localeCursor.productId}, ${localeCursor.locale})
      ORDER BY d.product_id, d.locale
      LIMIT ${REBUILD_PAGE_SIZE}
    `);

    if (rows.length === 0) {
      break;
    }
    for (const row of rows) {
      await writer.addGroup(
        buildProductSearchDocStatements(db, storeId, row.productId, row.locale)
      );
      locales += 1;
    }
    const last = rows[rows.length - 1]!;
    localeCursor = { productId: last.productId, locale: last.locale };
    if (rows.length < REBUILD_PAGE_SIZE) {
      break;
    }
  }

  await writer.flush();
  return { products, locales };
}
