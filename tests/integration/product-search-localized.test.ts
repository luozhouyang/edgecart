import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import {
  createProductForStore,
  deleteProductForStore,
  listProductsForStore,
  product,
  store,
  updateProductForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { createProductSchema } from "../../packages/api-schemas/src/index.ts";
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

async function createProduct(
  input: {
    title: string;
    subtitle?: string;
    description?: string;
    handle: string;
  },
  targetStoreId = storeId
) {
  return await createProductForStore(
    db,
    targetStoreId,
    createProductSchema.parse({ ...input, status: "published" })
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

async function matchLegacy(
  match: string,
  targetStoreId = storeId
): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT p.id AS productId
     FROM product_search
     JOIN product p ON p.rowid = product_search.rowid
     WHERE product_search MATCH ?
       AND p.store_id = ?
       AND p.deleted_at IS NULL
     ORDER BY p.id`
  )
    .bind(match, targetStoreId)
    .all<{ productId: string }>();
  return results.map((row) => row.productId);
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
  });

  test("keeps the legacy product_search index maintained", async () => {
    const created = await createProduct({
      title: "Blue Cotton Shirt",
      description: "A lightweight shirt",
      handle: "blue-cotton-shirt",
    });
    expect(await matchLegacy("cotton")).toEqual([created.id]);

    await updateProductForStore(db, storeId, created.id, {
      title: "Wool Coat",
      description: "A warm coat",
      handle: "wool-coat",
    });
    expect(await matchLegacy("cotton")).toEqual([]);
    expect(await matchLegacy("wool")).toEqual([created.id]);

    const found = await listProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "wool" },
      {}
    );
    expect(found.products.map((entry) => entry.id)).toEqual([created.id]);

    await deleteProductForStore(db, storeId, created.id);
    expect(await matchLegacy("wool")).toEqual([]);
    const afterDelete = await listProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "wool" },
      {}
    );
    expect(afterDelete.products).toHaveLength(0);
  });
});
