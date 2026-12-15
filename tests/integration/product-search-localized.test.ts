import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  createApiKeyForStore,
  createProductForStore,
  currency,
  deleteProductForStore,
  deleteTranslationForStore,
  deleteVariantForStore,
  listProductsForStore,
  listStorefrontProducts,
  product,
  productSalesChannel,
  rebuildAllProductSearchDocsForStore,
  restoreProductForStore,
  searchProductsForStore,
  store,
  storeCurrency,
  updateProductForStore,
  upsertTranslationsForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { createProductSchema } from "../../packages/api-schemas/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, testDb } from "./helpers";

let db: CommerceDatabase;
const storeId = "str_search_v2";
const otherStoreId = "str_search_v2_other";

interface SearchDocRow {
  id: number;
  store_id: string;
  product_id: string;
  locale: string;
}

interface SearchContentRow {
  rowid: number;
  title: string;
  subtitle: string;
  description: string;
  handle: string;
}

async function seedStore(id = storeId): Promise<void> {
  await db.insert(store).values({
    id,
    name: `Search store ${id}`,
    handle: `search-store-${id.replaceAll("_", "-")}`,
  });
}

interface CreateProductTestInput {
  title: string;
  subtitle?: string;
  description?: string;
  handle: string;
  status?: "draft" | "published" | "proposed" | "rejected";
  options?: { title: string; values?: string[]; isExclusive?: boolean }[];
  variants?: {
    title: string;
    sku?: string;
    options?: Record<string, string>;
  }[];
  images?: { url: string; rank?: number }[];
}

async function createProduct(
  input: CreateProductTestInput,
  targetStoreId = storeId
) {
  return await createProductForStore(
    db,
    targetStoreId,
    createProductSchema.parse({
      ...input,
      status: input.status ?? "published",
    })
  );
}

async function findBaseDoc(
  productId: string,
  targetStoreId = storeId
): Promise<SearchDocRow | null> {
  return await env.DB.prepare(
    "SELECT id, store_id, product_id, locale FROM product_search_doc WHERE store_id = ? AND product_id = ? AND locale = ''"
  )
    .bind(targetStoreId, productId)
    .first<SearchDocRow>();
}

async function findContent(rowid: number): Promise<SearchContentRow | null> {
  return await env.DB.prepare(
    "SELECT rowid, title, subtitle, description, handle FROM product_search_doc_content WHERE rowid = ?"
  )
    .bind(rowid)
    .first<SearchContentRow>();
}

async function matchLocalized(
  match: string,
  locale = "",
  targetStoreId = storeId
): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT d.product_id AS productId
     FROM product_search_localized
     JOIN product_search_doc d ON d.id = product_search_localized.rowid
     WHERE product_search_localized MATCH ?
       AND d.store_id = ?
       AND d.locale = ?
     ORDER BY d.product_id`
  )
    .bind(match, targetStoreId, locale)
    .all<{ productId: string }>();
  return results.map((row) => row.productId);
}

/**
 * Queries the contentless FTS table without joining product_search_doc so
 * stale index terms are detected even after their document rows are removed.
 */
async function matchLocalizedRaw(match: string): Promise<number[]> {
  const { results } = await env.DB.prepare(
    "SELECT rowid FROM product_search_localized WHERE product_search_localized MATCH ? ORDER BY rowid"
  )
    .bind(match)
    .all<{ rowid: number }>();
  return results.map((row) => row.rowid);
}

async function assertFtsIntegrity(): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO product_search_localized(product_search_localized) VALUES('integrity-check')"
  ).run();
}

async function findLocaleDoc(
  productId: string,
  locale: string,
  targetStoreId = storeId
): Promise<SearchDocRow | null> {
  return await env.DB.prepare(
    "SELECT id, store_id, product_id, locale FROM product_search_doc WHERE store_id = ? AND product_id = ? AND locale = ?"
  )
    .bind(targetStoreId, productId, locale)
    .first<SearchDocRow>();
}

async function addLocaleDoc(
  productId: string,
  locale: string,
  fields: {
    title: string;
    subtitle?: string;
    description?: string;
    handle: string;
  }
): Promise<number> {
  const subtitle = fields.subtitle ?? "";
  const description = fields.description ?? "";
  await env.DB.prepare(
    "INSERT INTO product_search_doc (store_id, product_id, locale) VALUES (?, ?, ?)"
  )
    .bind(storeId, productId, locale)
    .run();
  const doc = await env.DB.prepare(
    "SELECT id FROM product_search_doc WHERE store_id = ? AND product_id = ? AND locale = ?"
  )
    .bind(storeId, productId, locale)
    .first<{ id: number }>();
  const docId = doc!.id;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO product_search_doc_content (rowid, title, subtitle, description, handle) VALUES (?, ?, ?, ?, ?)"
    ).bind(docId, fields.title, subtitle, description, fields.handle),
    env.DB.prepare(
      "INSERT INTO product_search_localized (rowid, title, subtitle, description, handle) VALUES (?, ?, ?, ?, ?)"
    ).bind(docId, fields.title, subtitle, description, fields.handle),
  ]);
  return docId;
}

interface ProductTranslations {
  title?: string;
  subtitle?: string;
  description?: string;
  handle?: string;
}

async function translate(
  productId: string,
  locale: string,
  translations: ProductTranslations,
  targetStoreId = storeId
) {
  return await upsertTranslationsForStore(db, targetStoreId, {
    entityType: "product",
    entityId: productId,
    locale,
    translations,
  });
}

async function searchLocalized(
  q: string,
  locale?: string,
  targetStoreId = storeId
) {
  return await searchProductsForStore(
    db,
    targetStoreId,
    { limit: 20, offset: 0, q },
    { locale }
  );
}

async function seedStorefrontKey() {
  await db.insert(currency).values({
    code: "usd",
    symbol: "$",
    symbolNative: "$",
    name: "US Dollar",
    decimalDigits: 2,
  });
  await db.insert(storeCurrency).values({
    id: "scur_search_http",
    storeId,
    currencyCode: "usd",
    isDefault: true,
  });
  return await createApiKeyForStore(db, storeId, "user_search_http", {
    title: "Storefront",
    type: "publishable",
    salesChannelIds: [],
  });
}

beforeEach(async () => {
  await resetDatabase();
  db = testDb();
  await seedStore();
});

describe("localized product search documents", () => {
  test("migration backfills a base document for every product", async () => {
    const first = await createProduct({
      title: "Blue Cotton Shirt",
      subtitle: "Summer collection",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
    });
    const second = await createProduct({
      title: "Leather Hiking Boots",
      description: "Waterproof boots for the trail",
      handle: "leather-hiking-boots",
    });
    await seedStore(otherStoreId);
    const other = await createProduct(
      {
        title: "Other Store Scarf",
        description: "A woollen scarf",
        handle: "other-store-scarf",
      },
      otherStoreId
    );

    // Simulate a database that predates the localized document tables/triggers.
    await env.DB.prepare("DELETE FROM product_search_doc").run();
    await env.DB.prepare(
      "INSERT INTO product_search_localized(product_search_localized) VALUES('delete-all')"
    ).run();
    expect(await matchLocalized("cotton")).toEqual([]);

    const migration = env.TEST_MIGRATIONS.find((entry) =>
      entry.name.includes("product_search_localized")
    );
    expect(migration).toBeDefined();
    const backfill = migration!.queries.filter((query) => {
      const body = query.replace(/^\s*--.*$/gm, "").trim();
      return (
        body.startsWith("INSERT") &&
        /product_search_(doc|doc_content|localized)/.test(body)
      );
    });
    expect(backfill).toHaveLength(3);

    // The backfill is idempotent-ish: applying it twice keeps one row/doc.
    for (let round = 0; round < 2; round += 1) {
      await env.DB.batch(
        backfill.map((statement) => env.DB.prepare(statement))
      );
    }

    const docCount = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE locale = ''"
    ).first<{ n: number }>();
    expect(docCount!.n).toBe(3);

    const contentCount = await env.DB.prepare(
      `SELECT count(*) AS n
       FROM product_search_doc d
       JOIN product_search_doc_content c ON c.rowid = d.id
       JOIN product p ON p.id = d.product_id AND p.store_id = d.store_id
       WHERE d.locale = ''
         AND c.title = p.title
         AND c.subtitle = coalesce(p.subtitle, '')
         AND c.description = coalesce(p.description, '')
         AND c.handle = p.handle`
    ).first<{ n: number }>();
    expect(contentCount!.n).toBe(3);

    expect(await matchLocalized("cotton")).toEqual([first.id]);
    expect(await matchLocalized("boots")).toEqual([second.id]);
    expect(await matchLocalized("scarf", "", otherStoreId)).toEqual([other.id]);
    expect(await matchLocalized("scarf")).toEqual([]);
  });

  test("creating a product adds a searchable base document", async () => {
    const created = await createProduct({
      title: "Blue Cotton Shirt",
      subtitle: "Summer collection",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
    });

    const doc = await findBaseDoc(created.id);
    expect(doc).not.toBeNull();
    expect(doc!.store_id).toBe(storeId);
    expect(doc!.product_id).toBe(created.id);
    expect(doc!.locale).toBe("");

    expect(await findContent(doc!.id)).toEqual({
      rowid: doc!.id,
      title: "Blue Cotton Shirt",
      subtitle: "Summer collection",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
    });

    expect(await matchLocalized("cotton")).toEqual([created.id]);
    expect(await matchLocalized("summer")).toEqual([created.id]);
    expect(await matchLocalized("lightweight")).toEqual([created.id]);
    expect(await matchLocalized("boots")).toEqual([]);
  });

  test("enforces one document per store/product/locale and cascades content", async () => {
    const created = await createProduct({
      title: "Unique Doc Test",
      handle: "unique-doc-test",
    });
    const base = await findBaseDoc(created.id);
    expect(base).not.toBeNull();

    await expect(
      env.DB.prepare(
        "INSERT INTO product_search_doc (store_id, product_id, locale) VALUES (?, ?, '')"
      )
        .bind(storeId, created.id)
        .run()
    ).rejects.toThrow(/UNIQUE/i);

    await env.DB.prepare(
      "INSERT INTO product_search_doc (store_id, product_id, locale) VALUES (?, ?, 'fr')"
    )
      .bind(storeId, created.id)
      .run();
    const fr = await env.DB.prepare(
      "SELECT id FROM product_search_doc WHERE store_id = ? AND product_id = ? AND locale = 'fr'"
    )
      .bind(storeId, created.id)
      .first<{ id: number }>();

    await expect(
      env.DB.prepare(
        "INSERT INTO product_search_doc (store_id, product_id, locale) VALUES (?, ?, 'fr')"
      )
        .bind(storeId, created.id)
        .run()
    ).rejects.toThrow(/UNIQUE/i);

    await env.DB.prepare(
      "INSERT INTO product_search_doc_content (rowid, title, subtitle, description, handle) VALUES (?, 'Titre', '', '', 'titre')"
    )
      .bind(fr!.id)
      .run();
    expect(await findContent(fr!.id)).toMatchObject({ title: "Titre" });

    await env.DB.prepare("DELETE FROM product_search_doc WHERE id = ?")
      .bind(fr!.id)
      .run();
    expect(await findContent(fr!.id)).toBeNull();
  });

  test("updating a product refreshes base content and FTS terms and clears locale docs", async () => {
    const created = await createProduct({
      title: "Blue Cotton Shirt",
      subtitle: "Summer collection",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
    });
    const base = await findBaseDoc(created.id);
    await addLocaleDoc(created.id, "fr", {
      title: "Chemise en coton",
      subtitle: "Collection ete",
      description: "Une chemise legere",
      handle: "chemise-coton",
    });
    expect(await matchLocalized("chemise", "fr")).toEqual([created.id]);

    await updateProductForStore(db, storeId, created.id, {
      title: "Wool Winter Coat",
      subtitle: "Warm layer",
      description: "A cozy wool coat for cold days",
      handle: "wool-winter-coat",
    });

    const updatedBase = await findBaseDoc(created.id);
    expect(updatedBase).not.toBeNull();
    expect(updatedBase!.id).toBe(base!.id);
    expect(await findContent(base!.id)).toEqual({
      rowid: base!.id,
      title: "Wool Winter Coat",
      subtitle: "Warm layer",
      description: "A cozy wool coat for cold days",
      handle: "wool-winter-coat",
    });

    expect(await matchLocalized("cotton")).toEqual([]);
    expect(await matchLocalized("shirt")).toEqual([]);
    expect(await matchLocalized("wool")).toEqual([created.id]);
    expect(await matchLocalized("winter")).toEqual([created.id]);
    expect(await matchLocalized("layer")).toEqual([created.id]);

    expect(await matchLocalized("chemise", "fr")).toEqual([]);
    expect(await matchLocalizedRaw("chemise")).toEqual([]);
    const localeDocs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE product_id = ? AND locale <> ''"
    )
      .bind(created.id)
      .first<{ n: number }>();
    expect(localeDocs!.n).toBe(0);
    const allDocs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE product_id = ?"
    )
      .bind(created.id)
      .first<{ n: number }>();
    expect(allDocs!.n).toBe(1);
    const contentRows = await env.DB.prepare(
      `SELECT count(*) AS n
       FROM product_search_doc_content c
       JOIN product_search_doc d ON d.id = c.rowid
       WHERE d.product_id = ?`
    )
      .bind(created.id)
      .first<{ n: number }>();
    expect(contentRows!.n).toBe(1);
  });

  test("soft delete clears locale docs and hides base matches", async () => {
    const created = await createProduct({
      title: "Soft Delete Jacket",
      description: "A light jacket",
      handle: "soft-delete-jacket",
    });
    await addLocaleDoc(created.id, "fr", {
      title: "Veste",
      subtitle: "",
      description: "Une veste",
      handle: "veste",
    });
    expect(await matchLocalized("veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("jacket")).toEqual([created.id]);

    await deleteProductForStore(db, storeId, created.id);

    const base = await findBaseDoc(created.id);
    expect(base).not.toBeNull();
    expect(await matchLocalized("veste", "fr")).toEqual([]);
    expect(await matchLocalizedRaw("veste")).toEqual([]);
    const localeDocs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE product_id = ? AND locale <> ''"
    )
      .bind(created.id)
      .first<{ n: number }>();
    expect(localeDocs!.n).toBe(0);

    const result = await listProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "jacket" },
      {}
    );
    expect(result.products).toHaveLength(0);
  });

  test("hard-deleting a product removes docs, content and FTS terms", async () => {
    const productId = "prod_localized_delete";
    await db.insert(product).values({
      id: productId,
      storeId,
      title: "Disposable Summer Hat",
      description: "A light hat for sunny days",
      handle: "disposable-summer-hat",
    });
    const base = await findBaseDoc(productId);
    expect(base).not.toBeNull();
    await addLocaleDoc(productId, "fr", {
      title: "Chapeau d'ete",
      subtitle: "",
      description: "Un chapeau leger",
      handle: "chapeau-ete",
    });
    expect(await matchLocalized("hat")).toEqual([productId]);
    expect(await matchLocalized("chapeau", "fr")).toEqual([productId]);

    await env.DB.prepare("DELETE FROM product WHERE id = ? AND store_id = ?")
      .bind(productId, storeId)
      .run();

    expect(await findBaseDoc(productId)).toBeNull();
    const docs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE product_id = ?"
    )
      .bind(productId)
      .first<{ n: number }>();
    expect(docs!.n).toBe(0);
    const content = await env.DB.prepare(
      `SELECT count(*) AS n
       FROM product_search_doc_content c
       LEFT JOIN product_search_doc d ON d.id = c.rowid
       WHERE d.id IS NULL`
    ).first<{ n: number }>();
    expect(content!.n).toBe(0);
    expect(await matchLocalized("hat")).toEqual([]);
    expect(await matchLocalized("chapeau", "fr")).toEqual([]);
    expect(await matchLocalizedRaw("hat")).toEqual([]);
    expect(await matchLocalizedRaw("chapeau")).toEqual([]);
  });

  test("hard-deleting a store removes docs, content and FTS terms without orphans", async () => {
    await seedStore(otherStoreId);
    const doomed = await createProduct({
      title: "Store Delete Shirt",
      description: "A cotton shirt",
      handle: "store-delete-shirt",
    });
    await translate(doomed.id, "fr", {
      title: "Chemise Supprimee",
      description: "Une chemise",
    });
    const survivor = await createProduct(
      {
        title: "Other Store Shoes",
        description: "Other shoes",
        handle: "other-store-shoes",
      },
      otherStoreId
    );
    await translate(
      survivor.id,
      "fr",
      {
        title: "Chaussures Autres",
        description: "Autres chaussures",
      },
      otherStoreId
    );
    const doomedBase = await findBaseDoc(doomed.id);
    const doomedLocale = await findLocaleDoc(doomed.id, "fr");
    expect(doomedBase).not.toBeNull();
    expect(doomedLocale).not.toBeNull();
    expect(await matchLocalized("delete")).toEqual([doomed.id]);
    expect(await matchLocalized("chemise", "fr")).toEqual([doomed.id]);
    expect(await matchLocalized("other", "", otherStoreId)).toEqual([
      survivor.id,
    ]);
    expect(await matchLocalized("chaussures", "fr", otherStoreId)).toEqual([
      survivor.id,
    ]);

    await env.DB.prepare("DELETE FROM store WHERE id = ?").bind(storeId).run();

    const remainingDocs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE store_id = ?"
    )
      .bind(storeId)
      .first<{ n: number }>();
    expect(remainingDocs!.n).toBe(0);
    expect(await findContent(doomedBase!.id)).toBeNull();
    expect(await findContent(doomedLocale!.id)).toBeNull();
    expect(await matchLocalizedRaw("delete")).toEqual([]);
    expect(await matchLocalizedRaw("shirt")).toEqual([]);
    expect(await matchLocalizedRaw("chemise")).toEqual([]);
    expect(await matchLocalizedRaw("supprimee")).toEqual([]);

    // Other stores' search documents and terms are untouched.
    expect(await matchLocalized("other", "", otherStoreId)).toEqual([
      survivor.id,
    ]);
    expect(await matchLocalized("chaussures", "fr", otherStoreId)).toEqual([
      survivor.id,
    ]);
    await assertFtsIntegrity();
  });

  test("drops the legacy product_search table and triggers while maintaining v2 base docs", async () => {
    const legacyObjects = await env.DB.prepare(
      `SELECT type, name
       FROM sqlite_master
       WHERE name IN (
         'product_search',
         'product_search_data',
         'product_search_idx',
         'product_search_content',
         'product_search_docsize',
         'product_search_config',
         'product_search_after_insert',
         'product_search_after_update',
         'product_search_after_delete'
       )`
    ).all<{ type: string; name: string }>();
    expect(legacyObjects.results).toEqual([]);

    const created = await createProduct({
      title: "Blue Cotton Shirt",
      description: "A lightweight shirt",
      handle: "blue-cotton-shirt",
    });
    expect(await matchLocalized("cotton")).toEqual([created.id]);

    await updateProductForStore(db, storeId, created.id, {
      title: "Wool Coat",
      description: "A warm coat",
      handle: "wool-coat",
    });
    expect(await matchLocalized("cotton")).toEqual([]);
    expect(await matchLocalized("wool")).toEqual([created.id]);
    expect(await matchLocalizedRaw("cotton")).toEqual([]);

    const found = await listProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "wool" },
      {}
    );
    expect(found.products.map((entry) => entry.id)).toEqual([created.id]);
    await env.DB.prepare(
      "INSERT INTO product_search_localized(product_search_localized) VALUES('integrity-check')"
    ).run();

    await deleteProductForStore(db, storeId, created.id);
    const afterDelete = await listProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "wool" },
      {}
    );
    expect(afterDelete.products).toHaveLength(0);
    // The base document/FTS terms remain for the soft-deleted product (the
    // query layer filters deleted_at), matching the v2 trigger invariant.
    const baseAfterDelete = await findBaseDoc(created.id);
    expect(baseAfterDelete).not.toBeNull();
    expect(await matchLocalizedRaw("wool")).toEqual([baseAfterDelete!.id]);
    await env.DB.prepare(
      "INSERT INTO product_search_localized(product_search_localized) VALUES('integrity-check')"
    ).run();
  });

  test("localized search matches translations and falls back to base when locale misses", async () => {
    const created = await createProduct({
      title: "Canvas Shoes",
      subtitle: "Summer sneakers",
      description: "Lightweight everyday shoes",
      handle: "canvas-shoes",
    });

    await translate(created.id, "en", {
      title: "Canvas Sneakers",
      subtitle: "Summer trainers",
      description: "Lightweight everyday sneakers",
      handle: "canvas-sneakers",
    });
    await translate(created.id, "fr", {
      title: "Chaussures en toile",
      subtitle: "Baskets d'ete",
      description: "Chaussures legeres pour tous les jours",
      handle: "chaussures-en-toile",
    });

    expect(await matchLocalized("chaussures", "fr")).toEqual([created.id]);
    expect(await matchLocalized("sneakers", "en")).toEqual([created.id]);

    const localized = await searchLocalized("Chaussures", "fr");
    expect(localized.count).toBe(1);
    expect(localized.products.map((entry) => entry.id)).toEqual([created.id]);

    // filters.locale and the optional locale argument both opt into locale search.
    const viaFilters = await listProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "Chaussures" },
      { locale: "fr" }
    );
    expect(viaFilters.products.map((entry) => entry.id)).toEqual([created.id]);
    const viaArgument = await listProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "Chaussures" },
      {},
      undefined,
      "fr"
    );
    expect(viaArgument.products.map((entry) => entry.id)).toEqual([created.id]);

    // The French document has no English "Canvas" terms, so the query falls
    // back to the base index and still matches.
    const fallback = await searchLocalized("Canvas", "fr");
    expect(fallback.count).toBe(1);
    expect(fallback.products.map((entry) => entry.id)).toEqual([created.id]);

    const english = await searchLocalized("Sneakers", "en");
    expect(english.count).toBe(1);
    expect(english.products.map((entry) => entry.id)).toEqual([created.id]);
  });

  test("deleting a translation removes its locale document and falls back to base", async () => {
    const created = await createProduct({
      title: "Winter Boots",
      description: "Warm leather boots",
      handle: "winter-boots",
    });
    const translations = await translate(created.id, "fr", {
      title: "Bottes d'hiver",
    });
    const titleTranslation = translations.find(
      (entry) => entry.field === "title"
    );
    expect(titleTranslation).toBeDefined();
    expect(await matchLocalized("bottes", "fr")).toEqual([created.id]);
    expect(await matchLocalizedRaw("bottes")).toHaveLength(1);

    expect((await searchLocalized("Bottes", "fr")).count).toBe(1);

    await deleteTranslationForStore(db, storeId, titleTranslation!.id);

    expect(await matchLocalized("bottes", "fr")).toEqual([]);
    expect(await matchLocalizedRaw("bottes")).toEqual([]);
    const localeDocs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE product_id = ? AND locale = 'fr'"
    )
      .bind(created.id)
      .first<{ n: number }>();
    expect(localeDocs!.n).toBe(0);

    // The French word is gone from both indexes; an English keyword falls
    // back to the base document.
    expect((await searchLocalized("Bottes", "fr")).count).toBe(0);
    const fallback = await searchLocalized("Winter", "fr");
    expect(fallback.count).toBe(1);
    expect(fallback.products.map((entry) => entry.id)).toEqual([created.id]);
  });

  test("soft delete hides the product in all locales and restore rebuilds localized docs and children", async () => {
    const created = await createProduct({
      title: "Silk Scarf",
      subtitle: "Summer accessory",
      description: "Soft silk scarf",
      handle: "silk-scarf",
      options: [{ title: "Size", values: ["S", "M"] }],
      variants: [
        { title: "Small", sku: "SILK-S", options: { Size: "S" } },
        { title: "Medium", sku: "SILK-M", options: { Size: "M" } },
      ],
      images: [
        { url: "https://example.com/scarf-one.jpg", rank: 0 },
        { url: "https://example.com/scarf-two.jpg", rank: 1 },
      ],
    });
    const individuallyDeletedVariant = created.variants[0]!;
    const survivingVariant = created.variants[1]!;
    await deleteVariantForStore(
      db,
      storeId,
      created.id,
      individuallyDeletedVariant.id
    );
    await translate(created.id, "fr", {
      title: "Foulard en soie",
      subtitle: "Accessoire d'ete",
      description: "Foulard doux en soie",
      handle: "foulard-soie",
    });
    expect((await searchLocalized("Foulard", "fr")).count).toBe(1);
    expect((await searchLocalized("Silk", "fr")).count).toBe(1);

    await deleteProductForStore(db, storeId, created.id);

    expect((await searchLocalized("Foulard", "fr")).count).toBe(0);
    expect((await searchLocalized("Silk", "fr")).count).toBe(0);
    expect((await searchLocalized("Silk", undefined)).count).toBe(0);
    expect(await matchLocalized("foulard", "fr")).toEqual([]);
    expect(await matchLocalizedRaw("foulard")).toEqual([]);

    const restoredProduct = await restoreProductForStore(
      db,
      storeId,
      created.id
    );

    expect(restoredProduct.options.map((option) => option.title)).toEqual([
      "Size",
    ]);
    expect(restoredProduct.variants.map((variant) => variant.id)).toEqual([
      survivingVariant.id,
    ]);
    expect(
      restoredProduct.images.map((image) => image.url).sort()
    ).toEqual([
      "https://example.com/scarf-one.jpg",
      "https://example.com/scarf-two.jpg",
    ]);

    const childRows = await env.DB.prepare(
      `SELECT
         (SELECT deleted_at FROM product_variant WHERE id = ?) AS deleted_variant_at,
         (SELECT deleted_at FROM product_variant WHERE id = ?) AS active_variant_at,
         (SELECT deleted_at FROM product_option WHERE product_id = ? LIMIT 1) AS option_at`
    )
      .bind(
        individuallyDeletedVariant.id,
        survivingVariant.id,
        created.id
      )
      .first<{
        deleted_variant_at: number | null;
        active_variant_at: number | null;
        option_at: number | null;
      }>();
    expect(childRows?.deleted_variant_at).not.toBeNull();
    expect(childRows?.active_variant_at).toBeNull();
    expect(childRows?.option_at).toBeNull();
    const deletedImages = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_image WHERE product_id = ? AND deleted_at IS NOT NULL"
    )
      .bind(created.id)
      .first<{ n: number }>();
    expect(deletedImages!.n).toBe(0);

    const restored = await env.DB.prepare(
      "SELECT deleted_at FROM product WHERE id = ? AND store_id = ?"
    )
      .bind(created.id, storeId)
      .first<{ deleted_at: number | null }>();
    expect(restored?.deleted_at).toBeNull();
    // The restore UPDATE fired the product trigger, refreshing the base doc.
    const base = await findBaseDoc(created.id);
    expect(await findContent(base!.id)).toMatchObject({
      title: "Silk Scarf",
      subtitle: "Summer accessory",
      description: "Soft silk scarf",
      handle: "silk-scarf",
    });
    expect(await matchLocalized("silk", "", storeId)).toEqual([created.id]);
    expect(await matchLocalized("foulard", "fr")).toEqual([created.id]);
    expect(await matchLocalizedRaw("foulard")).toHaveLength(1);
    expect((await searchLocalized("Foulard", "fr")).count).toBe(1);
    expect((await searchLocalized("Silk", "fr")).count).toBe(1);
    expect((await searchLocalized("Silk", undefined)).count).toBe(1);
  });

  test("base and admin-style queries ignore localized documents", async () => {
    const created = await createProduct({
      title: "Classic Jacket",
      subtitle: "Everyday coat",
      description: "A classic jacket",
      handle: "classic-jacket",
    });
    await translate(created.id, "fr", {
      title: "Veste classique",
      subtitle: "Manteau quotidien",
      description: "Une veste classique",
      handle: "veste-classique",
    });

    expect((await searchLocalized("Veste", undefined)).count).toBe(0);
    expect((await searchLocalized("Veste", "")).count).toBe(0);
    const adminLike = await listProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "Veste" },
      { status: "published" }
    );
    expect(adminLike.count).toBe(0);
    expect((await searchLocalized("Classic", undefined)).count).toBe(1);

    // Storefront localized search sees the French document.
    expect((await searchLocalized("Veste", "fr")).count).toBe(1);
    // An English-only keyword falls back to the base document.
    expect((await searchLocalized("Jacket", "fr")).count).toBe(1);
  });

  test("product base updates rebuild localized documents from translation rows", async () => {
    const created = await createProduct({
      title: "Old Jacket",
      subtitle: "Old subtitle",
      description: "Old description",
      handle: "old-jacket",
    });
    await translate(created.id, "fr", { title: "Veste" });

    expect(await matchLocalized("veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("old", "fr")).toEqual([created.id]);

    await updateProductForStore(db, storeId, created.id, {
      title: "New Jacket",
      subtitle: "New subtitle",
      description: "New description",
      handle: "new-jacket",
    });

    // The UPDATE trigger clears localized docs; the update path rebuilds them
    // from the new base fields plus the existing translation rows.
    expect(await matchLocalized("veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("new", "fr")).toEqual([created.id]);
    expect(await matchLocalized("old", "fr")).toEqual([]);
    expect(await matchLocalizedRaw("old")).toEqual([]);
    const base = await findBaseDoc(created.id);
    expect(await findContent(base!.id)).toMatchObject({
      title: "New Jacket",
      subtitle: "New subtitle",
      description: "New description",
      handle: "new-jacket",
    });
    expect((await searchLocalized("Veste", "fr")).count).toBe(1);
    expect((await searchLocalized("New", "fr")).count).toBe(1);
    expect((await searchLocalized("Old", "fr")).count).toBe(0);
  });

  test("updating a product rebuilds all locale docs in the same batch and removes stale locales", async () => {
    const created = await createProduct({
      title: "Old Jacket",
      description: "Old description",
      handle: "old-jacket",
    });
    await translate(created.id, "fr", { title: "Veste Francaise" });
    await translate(created.id, "de", { title: "Deutsche Jacke" });
    const staleDocId = await addLocaleDoc(created.id, "es", {
      title: "Chaqueta Vieja",
      description: "Una chaqueta vieja",
      handle: "chaqueta-vieja",
    });
    expect(await matchLocalized("veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("deutsche", "de")).toEqual([created.id]);
    expect(await matchLocalized("chaqueta", "es")).toEqual([created.id]);

    await updateProductForStore(db, storeId, created.id, {
      title: "New Jacket",
      description: "New description",
      handle: "new-jacket",
    });

    // Locale search is already available when updateProductForStore resolves.
    expect(await matchLocalized("veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("new", "fr")).toEqual([created.id]);
    expect(await matchLocalized("old", "fr")).toEqual([]);
    expect(await matchLocalized("deutsche", "de")).toEqual([created.id]);
    expect(await matchLocalized("new", "de")).toEqual([created.id]);
    expect(await matchLocalized("old", "de")).toEqual([]);
    expect((await searchLocalized("Veste", "fr")).count).toBe(1);
    expect((await searchLocalized("New", "fr")).count).toBe(1);
    expect((await searchLocalized("Old", "fr")).count).toBe(0);

    // Stale locale docs without translation rows are removed in the batch.
    expect(await matchLocalized("chaqueta", "es")).toEqual([]);
    expect(await matchLocalizedRaw("chaqueta")).toEqual([]);
    expect(await findLocaleDoc(created.id, "es")).toBeNull();
    expect(await findContent(staleDocId)).toBeNull();

    const frDoc = await findLocaleDoc(created.id, "fr");
    expect(frDoc).not.toBeNull();
    expect(await findContent(frDoc!.id)).toEqual({
      rowid: frDoc!.id,
      title: "Veste Francaise",
      subtitle: "",
      description: "New description",
      handle: "new-jacket",
    });
    await assertFtsIntegrity();
  });

  test("product update rolls back product and locale search docs when rebuild fails", async () => {
    const created = await createProduct({
      title: "Rollback Old Jacket",
      subtitle: "Old subtitle",
      description: "Old description",
      handle: "rollback-old-jacket",
    });
    await translate(created.id, "fr", { title: "Veste Rollback" });
    const baseBefore = await findBaseDoc(created.id);
    const baseContentBefore = await findContent(baseBefore!.id);
    const frBefore = await findLocaleDoc(created.id, "fr");
    const frContentBefore = await findContent(frBefore!.id);
    expect(await matchLocalized("veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("old", "fr")).toEqual([created.id]);

    await env.DB.prepare(
      `CREATE TRIGGER test_fail_product_update_search
       BEFORE INSERT ON product_search_doc_content
       BEGIN
         SELECT RAISE(ABORT, 'update search boom');
       END`
    ).run();
    try {
      await expect(
        updateProductForStore(db, storeId, created.id, {
          title: "Atomic New Jacket",
          subtitle: "New subtitle",
          description: "New description",
          handle: "atomic-new-jacket",
        })
      ).rejects.toThrow(/update search boom/);
    } finally {
      await env.DB.prepare(
        "DROP TRIGGER IF EXISTS test_fail_product_update_search"
      ).run();
    }

    const productRow = await env.DB.prepare(
      "SELECT title, subtitle, description, handle FROM product WHERE id = ? AND store_id = ?"
    )
      .bind(created.id, storeId)
      .first<{
        title: string;
        subtitle: string | null;
        description: string | null;
        handle: string;
      }>();
    expect(productRow).toEqual({
      title: "Rollback Old Jacket",
      subtitle: "Old subtitle",
      description: "Old description",
      handle: "rollback-old-jacket",
    });
    expect(await findBaseDoc(created.id)).toMatchObject({ id: baseBefore!.id });
    expect(await findContent(baseBefore!.id)).toEqual(baseContentBefore);
    expect(await findLocaleDoc(created.id, "fr")).toMatchObject({
      id: frBefore!.id,
    });
    expect(await findContent(frBefore!.id)).toEqual(frContentBefore);
    expect(await matchLocalized("veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("old", "fr")).toEqual([created.id]);
    expect(await matchLocalized("atomic", "fr")).toEqual([]);
    expect(await matchLocalizedRaw("atomic")).toEqual([]);
    await assertFtsIntegrity();

    await updateProductForStore(db, storeId, created.id, {
      title: "Atomic New Jacket",
      subtitle: "New subtitle",
      description: "New description",
      handle: "atomic-new-jacket",
    });
    expect(await matchLocalized("veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("atomic", "fr")).toEqual([created.id]);
    expect(await matchLocalized("old", "fr")).toEqual([]);
    expect(await matchLocalized("old", "")).toEqual([]);
    expect(await matchLocalized("atomic", "")).toEqual([created.id]);
    expect((await searchLocalized("Veste", "fr")).count).toBe(1);
    expect((await searchLocalized("Atomic", "fr")).count).toBe(1);
    await assertFtsIntegrity();
  });

  test("product restore rolls back product and locale search docs when rebuild fails", async () => {
    const created = await createProduct({
      title: "Restore Rollback Shoes",
      description: "Restore description",
      handle: "restore-rollback-shoes",
    });
    await translate(created.id, "fr", { title: "Chaussures Restauration" });
    expect(await matchLocalized("chaussures", "fr")).toEqual([created.id]);

    await deleteProductForStore(db, storeId, created.id);
    const deletedRow = await env.DB.prepare(
      "SELECT deleted_at FROM product WHERE id = ? AND store_id = ?"
    )
      .bind(created.id, storeId)
      .first<{ deleted_at: number | null }>();
    expect(deletedRow?.deleted_at).not.toBeNull();
    expect(await findLocaleDoc(created.id, "fr")).toBeNull();
    expect(await matchLocalized("chaussures", "fr")).toEqual([]);
    expect(await matchLocalizedRaw("chaussures")).toEqual([]);

    await env.DB.prepare(
      `CREATE TRIGGER test_fail_product_restore_search
       BEFORE INSERT ON product_search_doc_content
       BEGIN
         SELECT RAISE(ABORT, 'restore search boom');
       END`
    ).run();
    try {
      await expect(
        restoreProductForStore(db, storeId, created.id)
      ).rejects.toThrow(/restore search boom/);
    } finally {
      await env.DB.prepare(
        "DROP TRIGGER IF EXISTS test_fail_product_restore_search"
      ).run();
    }

    const stillDeleted = await env.DB.prepare(
      "SELECT deleted_at FROM product WHERE id = ? AND store_id = ?"
    )
      .bind(created.id, storeId)
      .first<{ deleted_at: number | null }>();
    expect(stillDeleted?.deleted_at).toBe(deletedRow?.deleted_at);
    expect(await findLocaleDoc(created.id, "fr")).toBeNull();
    expect(await matchLocalized("chaussures", "fr")).toEqual([]);
    expect(await matchLocalizedRaw("chaussures")).toEqual([]);
    expect(await findBaseDoc(created.id)).not.toBeNull();
    await assertFtsIntegrity();

    const restored = await restoreProductForStore(db, storeId, created.id);
    expect(restored.id).toBe(created.id);
    expect(await findLocaleDoc(created.id, "fr")).not.toBeNull();
    expect(await matchLocalized("chaussures", "fr")).toEqual([created.id]);
    expect((await searchLocalized("Chaussures", "fr")).count).toBe(1);
    expect((await searchLocalized("Restore")).count).toBe(1);
    await assertFtsIntegrity();
  });

  test("localized search and restore stay store-scoped", async () => {
    await seedStore(otherStoreId);
    const own = await createProduct({
      title: "Own Shoes",
      description: "Own footwear",
      handle: "own-shoes",
    });
    const other = await createProduct(
      {
        title: "Other Shoes",
        description: "Other footwear",
        handle: "other-shoes",
      },
      otherStoreId
    );
    await translate(own.id, "fr", {
      title: "Chaussures propres",
      subtitle: "Baskets",
      description: "Chaussures personnelles",
      handle: "chaussures-propres",
    });
    await translate(
      other.id,
      "fr",
      {
        title: "Chaussures autres",
        subtitle: "Bottes",
        description: "Chaussures differentes",
        handle: "chaussures-autres",
      },
      otherStoreId
    );

    const ownHits = await searchLocalized("Chaussures", "fr");
    expect(ownHits.products.map((entry) => entry.id)).toEqual([own.id]);
    const otherHits = await searchLocalized("Chaussures", "fr", otherStoreId);
    expect(otherHits.products.map((entry) => entry.id)).toEqual([other.id]);

    const fallback = await searchLocalized("Shoes", "fr");
    expect(fallback.products.map((entry) => entry.id)).toEqual([own.id]);

    await deleteProductForStore(db, otherStoreId, other.id);
    await expect(
      restoreProductForStore(db, storeId, other.id)
    ).rejects.toThrow(/not found/i);
    expect(await matchLocalized("chaussures", "fr", otherStoreId)).toEqual([]);
  });

  test("localized search keeps filters and pagination consistent", async () => {
    const first = await createProduct({
      title: "Alpha Item",
      description: "First",
      handle: "alpha-item",
    });
    const second = await createProduct({
      title: "Beta Item",
      description: "Second",
      handle: "beta-item",
    });
    const third = await createProduct({
      title: "Gamma Item",
      description: "Third",
      handle: "gamma-item",
    });
    const names = ["alpha", "beta", "gamma"];
    const products = [first, second, third];
    for (let index = 0; index < products.length; index += 1) {
      await translate(products[index]!.id, "fr", {
        title: `Chaussures ${names[index]}`,
        subtitle: `Modele ${names[index]}`,
        description: `Paire ${names[index]}`,
        handle: `chaussures-${names[index]}`,
      });
    }

    const page1 = await searchProductsForStore(
      db,
      storeId,
      { limit: 2, offset: 0, q: "Chaussures" },
      { locale: "fr" }
    );
    expect(page1.count).toBe(3);
    expect(page1.products).toHaveLength(2);
    const page2 = await searchProductsForStore(
      db,
      storeId,
      { limit: 2, offset: 2, q: "Chaussures" },
      { locale: "fr" }
    );
    expect(page2.count).toBe(3);
    expect(page2.products).toHaveLength(1);
    expect(
      new Set([...page1.products, ...page2.products].map((entry) => entry.id))
    ).toEqual(new Set([first.id, second.id, third.id]));

    const pastEnd = await searchProductsForStore(
      db,
      storeId,
      { limit: 2, offset: 10, q: "Chaussures" },
      { locale: "fr" }
    );
    expect(pastEnd.count).toBe(3);
    expect(pastEnd.products).toHaveLength(0);

    const fallback = await searchProductsForStore(
      db,
      storeId,
      {
        limit: 1,
        offset: 1,
        q: "Item",
        order: { field: "title", direction: "asc" },
      },
      { locale: "fr" }
    );
    expect(fallback.count).toBe(3);
    expect(fallback.products.map((entry) => entry.id)).toEqual([second.id]);

    await updateProductForStore(db, storeId, third.id, { status: "draft" });
    const published = await listProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "Chaussures" },
      { status: "published", locale: "fr" }
    );
    expect(published.count).toBe(2);
    expect(published.products.map((entry) => entry.id).sort()).toEqual(
      [first.id, second.id].sort()
    );
  });

  test("orders localized matches by bm25 relevance before default order", async () => {
    const focused = await createProduct({
      title: "Alpha",
      handle: "alpha",
    });
    const verbose = await createProduct({
      title: "Beta",
      description: "Un related item",
      handle: "beta",
    });
    await translate(focused.id, "fr", {
      title: "Chaussures",
      subtitle: "A",
      description: "",
      handle: "a",
    });
    await translate(verbose.id, "fr", {
      title: "Beta",
      subtitle: "Mode",
      description: "Chaussures dans une description plus longue",
      handle: "beta",
    });

    const result = await searchProductsForStore(
      db,
      storeId,
      {
        limit: 20,
        offset: 0,
        q: "Chaussures",
        order: { field: "created_at", direction: "desc" },
      },
      { locale: "fr" }
    );
    expect(result.count).toBe(2);
    expect(result.products.map((entry) => entry.id)).toEqual([
      focused.id,
      verbose.id,
    ]);
  });

  test("storefront product search honors locale query and x-medusa-locale header", async () => {
    const key = await seedStorefrontKey();
    const created = await createProduct({
      title: "Green Tea",
      description: "Organic green tea",
      handle: "green-tea",
    });
    await translate(created.id, "fr", {
      title: "The vert",
      subtitle: "Boisson",
      description: "The vert biologique",
      handle: "the-vert",
    });
    await db.insert(productSalesChannel).values({
      productId: created.id,
      salesChannelId: key.salesChannelIds[0]!,
    });

    const queryRes = await app.request(
      "http://localhost/api/store/products?q=vert&locale=%20fr%20",
      { headers: { "x-publishable-api-key": key.token } }
    );
    expect(queryRes.status).toBe(200);
    const queryBody = (await queryRes.json()) as {
      products: { id: string; title: string }[];
      count: number;
    };
    expect(queryBody.count).toBe(1);
    expect(queryBody.products[0]?.id).toBe(created.id);
    expect(queryBody.products[0]?.title).toBe("The vert");

    const headerRes = await app.request(
      "http://localhost/api/store/products?q=vert",
      {
        headers: {
          "x-publishable-api-key": key.token,
          "x-medusa-locale": "  fr  ",
        },
      }
    );
    expect(headerRes.status).toBe(200);
    const headerBody = (await headerRes.json()) as {
      products: { id: string; title: string }[];
      count: number;
    };
    expect(headerBody.count).toBe(1);
    expect(headerBody.products[0]?.title).toBe("The vert");

    const fallbackRes = await app.request(
      "http://localhost/api/store/products?q=Green&locale=fr",
      { headers: { "x-publishable-api-key": key.token } }
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackBody = (await fallbackRes.json()) as {
      products: { id: string; title: string }[];
      count: number;
    };
    expect(fallbackBody.count).toBe(1);
    expect(fallbackBody.products[0]?.id).toBe(created.id);
    expect(fallbackBody.products[0]?.title).toBe("The vert");
  });

  test("localized storefront ranking excludes draft and out-of-channel products", async () => {
    const key = await seedStorefrontKey();
    const channelId = key.salesChannelIds[0]!;
    const visible = await createProduct({
      title: "Visible Tea",
      description: "Tea one",
      handle: "visible-tea",
    });
    await translate(visible.id, "fr", {
      title: "Chaussures visibles",
      subtitle: "Visible",
      description: "Chaussures visibles",
      handle: "chaussures-visibles",
    });
    await db.insert(productSalesChannel).values({
      productId: visible.id,
      salesChannelId: channelId,
    });

    const draft = await createProduct({
      title: "Draft Item",
      handle: "draft-item",
      status: "draft",
    });
    await translate(draft.id, "fr", {
      title: "Chaussures brouillon",
      subtitle: "Brouillon",
      description: "Chaussures brouillon",
      handle: "chaussures-brouillon",
    });
    await db.insert(productSalesChannel).values({
      productId: draft.id,
      salesChannelId: channelId,
    });

    const hidden = await createProduct({
      title: "Hidden Item",
      handle: "hidden-item",
    });
    await translate(hidden.id, "fr", {
      title: "Chaussures cachees",
      subtitle: "Cachees",
      description: "Chaussures cachees",
      handle: "chaussures-cachees",
    });

    // All three have French locale docs matching the term, but only the
    // published product in the key's sales channel may be returned.
    expect((await matchLocalized("chaussures", "fr")).sort()).toEqual(
      [draft.id, hidden.id, visible.id].sort()
    );
    const res = await app.request(
      "http://localhost/api/store/products?q=Chaussures&locale=fr",
      { headers: { "x-publishable-api-key": key.token } }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      products: { id: string }[];
      count: number;
    };
    expect(body.count).toBe(1);
    expect(body.products.map((entry) => entry.id)).toEqual([visible.id]);

    // A keyword that only matches a filtered-out draft rolls back to the base
    // index and still returns nothing.
    const draftOnly = await createProduct({
      title: "Draft Base",
      handle: "draft-base",
      status: "draft",
    });
    await translate(draftOnly.id, "fr", { title: "Brouillon unique" });
    await db.insert(productSalesChannel).values({
      productId: draftOnly.id,
      salesChannelId: channelId,
    });
    const draftRes = await app.request(
      "http://localhost/api/store/products?q=Brouillon&locale=fr",
      { headers: { "x-publishable-api-key": key.token } }
    );
    expect(draftRes.status).toBe(200);
    const draftBody = (await draftRes.json()) as {
      products: { id: string }[];
      count: number;
    };
    expect(draftBody.count).toBe(0);
    expect(draftBody.products).toEqual([]);
  });

  test("localized search hydrates large pages with many sales channels without hitting D1 parameter limits", async () => {
    const channelCount = 101;
    const productCount = 100;
    const channelIds = Array.from(
      { length: channelCount },
      (_, index) => `sc_hydration_${String(index).padStart(3, "0")}`
    );
    const productIds: string[] = [];
    const statements: D1PreparedStatement[] = [];
    for (const channelId of channelIds) {
      statements.push(
        env.DB.prepare(
          "INSERT INTO sales_channel (id, store_id, name) VALUES (?, ?, ?)"
        ).bind(channelId, storeId, channelId)
      );
    }
    for (let index = 0; index < productCount; index += 1) {
      const id = `prod_hydration_${String(index).padStart(3, "0")}`;
      productIds.push(id);
      statements.push(
        env.DB.prepare(
          `INSERT INTO product (
             id, store_id, title, handle, status, description
           ) VALUES (?, ?, ?, ?, 'published', ?)`
        ).bind(
          id,
          storeId,
          `Hydration Product ${String(index).padStart(3, "0")}`,
          `hydration-product-${index}`,
          "bulk hydration item"
        )
      );
      statements.push(
        env.DB.prepare(
          "INSERT INTO product_sales_channel (product_id, sales_channel_id) VALUES (?, ?)"
        ).bind(id, channelIds[index % channelCount])
      );
      statements.push(
        env.DB.prepare(
          `INSERT INTO translation (
             id, store_id, entity_type, entity_id, locale, field, value
           ) VALUES (?, ?, 'product', ?, 'fr', 'title', ?)`
        ).bind(
          `tr_hydration_${index}`,
          storeId,
          id,
          `Chaussures ${String(index).padStart(3, "0")}`
        )
      );
    }
    for (let index = 0; index < statements.length; index += 50) {
      await env.DB.batch(statements.slice(index, index + 50));
    }
    await rebuildAllProductSearchDocsForStore(db, storeId, { locale: "fr" });

    const result = await listStorefrontProducts(
      db,
      storeId,
      {
        limit: productCount,
        offset: 0,
        q: "Chaussures",
        order: { field: "title", direction: "asc" },
      },
      {},
      {
        regionId: null,
        currencyCode: "usd",
        quantity: 1,
        customerId: null,
        customerGroupIds: [],
        salesChannelIds: channelIds,
      },
      "fr"
    );

    expect(result.count).toBe(productCount);
    expect(result.products).toHaveLength(productCount);
    expect(result.products.map((entry) => entry.id).sort()).toEqual(
      [...productIds].sort()
    );
    expect(result.products[0]?.title).toMatch(/^Chaussures /);
  });

  test("listStorefrontProducts trims padded locale for display translations and localized search", async () => {
    const key = await seedStorefrontKey();
    const channelId = key.salesChannelIds[0]!;
    const created = await createProduct({
      title: "Green Tea",
      description: "Organic green tea",
      handle: "green-tea-direct",
    });
    await translate(created.id, "fr", {
      title: "The vert",
      subtitle: "Boisson",
      description: "The vert biologique",
      handle: "the-vert",
    });
    await db.insert(productSalesChannel).values({
      productId: created.id,
      salesChannelId: channelId,
    });

    const context = {
      regionId: null,
      currencyCode: "usd",
      quantity: 1,
      customerId: null,
      customerGroupIds: [],
      salesChannelIds: [channelId],
    };

    const localized = await listStorefrontProducts(
      db,
      storeId,
      { limit: 20, offset: 0, q: "vert" },
      {},
      context,
      " fr "
    );
    expect(localized.count).toBe(1);
    expect(localized.products[0]?.id).toBe(created.id);
    expect(localized.products[0]?.title).toBe("The vert");

    const fallback = await listStorefrontProducts(
      db,
      storeId,
      { limit: 20, offset: 0, q: "Green" },
      {},
      context,
      " fr "
    );
    expect(fallback.count).toBe(1);
    expect(fallback.products[0]?.id).toBe(created.id);
    expect(fallback.products[0]?.title).toBe("The vert");

    const viaSearch = await searchProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "vert" },
      { locale: " fr " }
    );
    expect(viaSearch.count).toBe(1);
    expect(viaSearch.products[0]?.id).toBe(created.id);

    // Direct callers may pass the locale through filters instead of the
    // argument; search and display translation must both honor it.
    const viaFilters = await listStorefrontProducts(
      db,
      storeId,
      { limit: 20, offset: 0, q: "vert" },
      { locale: "fr" },
      context
    );
    expect(viaFilters.count).toBe(1);
    expect(viaFilters.products[0]?.id).toBe(created.id);
    expect(viaFilters.products[0]?.title).toBe("The vert");

    const viaFiltersFallback = await listStorefrontProducts(
      db,
      storeId,
      { limit: 20, offset: 0, q: "Green" },
      { locale: "fr" },
      context
    );
    expect(viaFiltersFallback.count).toBe(1);
    expect(viaFiltersFallback.products[0]?.id).toBe(created.id);
    expect(viaFiltersFallback.products[0]?.title).toBe("The vert");
  });

  test("POST /api/products/:id/restore restores a product and rebuilds locale docs", async () => {
    const created = await createProduct({
      title: "Wool Scarf",
      description: "Warm wool scarf",
      handle: "wool-scarf",
      options: [{ title: "Color", values: ["Red", "Blue"] }],
      variants: [
        { title: "Red", sku: "WOOL-R", options: { Color: "Red" } },
        { title: "Blue", sku: "WOOL-B", options: { Color: "Blue" } },
      ],
      images: [{ url: "https://example.com/wool-one.jpg", rank: 0 }],
    });
    const individuallyDeletedVariant = created.variants[0]!;
    const survivingVariant = created.variants[1]!;
    await deleteVariantForStore(
      db,
      storeId,
      created.id,
      individuallyDeletedVariant.id
    );
    await translate(created.id, "fr", {
      title: "Echarpe en laine",
      subtitle: "Accessoire",
      description: "Echarpe chaude",
      handle: "echarpe-laine",
    });
    await deleteProductForStore(db, storeId, created.id);
    expect((await searchLocalized("Echarpe", "fr")).count).toBe(0);

    const adminEmail = "restore-admin@example.com";
    const adminCookie = await signUpAndSignIn(adminEmail);
    await addStoreMember(storeId, adminEmail, "admin");

    const res = await app.request(
      `http://localhost/api/products/${created.id}/restore`,
      {
        method: "POST",
        headers: { cookie: adminCookie, "x-store-id": storeId },
      }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      product: {
        id: string;
        options: { title: string }[];
        variants: { id: string }[];
        images: { url: string }[];
      };
    };
    expect(body.product.id).toBe(created.id);
    expect(body.product.options.map((option) => option.title)).toEqual([
      "Color",
    ]);
    expect(body.product.variants.map((variant) => variant.id)).toEqual([
      survivingVariant.id,
    ]);
    expect(body.product.images.map((image) => image.url)).toEqual([
      "https://example.com/wool-one.jpg",
    ]);
    const base = await findBaseDoc(created.id);
    expect(await findContent(base!.id)).toMatchObject({
      title: "Wool Scarf",
      description: "Warm wool scarf",
      handle: "wool-scarf",
    });
    expect((await searchLocalized("Echarpe", "fr")).count).toBe(1);
    expect(await matchLocalizedRaw("echarpe")).toHaveLength(1);

    const viewerEmail = "restore-viewer@example.com";
    const viewerCookie = await signUpAndSignIn(viewerEmail);
    await addStoreMember(storeId, viewerEmail, "viewer");
    const denied = await app.request(
      `http://localhost/api/products/${created.id}/restore`,
      {
        method: "POST",
        headers: { cookie: viewerCookie, "x-store-id": storeId },
      }
    );
    expect(denied.status).toBe(404);

    const unauthorized = await app.request(
      `http://localhost/api/products/${created.id}/restore`,
      {
        method: "POST",
        headers: { "x-store-id": storeId },
      }
    );
    expect(unauthorized.status).toBe(401);
  });
});
