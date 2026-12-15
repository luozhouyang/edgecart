import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import {
  createProductForStore,
  deleteProductForStore,
  listProductsForStore,
  rebuildAllProductSearchDocsForStore,
  searchProductsForStore,
  store,
  updateProductForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { createProductSchema } from "../../packages/api-schemas/src/index.ts";
import { resetDatabase, testDb } from "./helpers";

let db: CommerceDatabase;
const storeId = "str_search";

async function search(q: string) {
  return await listProductsForStore(
    db,
    storeId,
    { limit: 20, offset: 0, q },
    {}
  );
}

beforeEach(async () => {
  await resetDatabase();
  db = testDb();
  await db.insert(store).values({
    id: storeId,
    name: "Search store",
    handle: "search-store",
  });
  await createProductForStore(
    db,
    storeId,
    createProductSchema.parse({
      title: "Blue Cotton Shirt",
      subtitle: "Summer collection",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
      status: "published",
    })
  );
  await createProductForStore(
    db,
    storeId,
    createProductSchema.parse({
      title: "Leather Hiking Boots",
      description: "Waterproof boots for the trail",
      handle: "leather-hiking-boots",
      status: "published",
    })
  );
});

describe("product full-text search", () => {
  test("matches title, description and prefixes", async () => {
    expect((await search("cotton shirt")).products.map((p) => p.title)).toEqual([
      "Blue Cotton Shirt",
    ]);
    expect((await search("waterproof")).products.map((p) => p.title)).toEqual([
      "Leather Hiking Boots",
    ]);
    expect((await search("boot")).products.map((p) => p.title)).toEqual([
      "Leather Hiking Boots",
    ]);
    expect((await search("summer")).products.map((p) => p.title)).toEqual([
      "Blue Cotton Shirt",
    ]);
  });

  test("ignores FTS operators in user input", async () => {
    expect((await search('cotton" OR * NEAR(')).products).toHaveLength(0);
    expect((await search("cotton")).products.map((p) => p.title)).toEqual([
      "Blue Cotton Shirt",
    ]);
  });

  test("keeps the index in sync with updates and soft deletes", async () => {
    const boots = (await search("boots")).products[0];
    await updateProductForStore(db, storeId, boots.id, {
      title: "Wool Coat",
      handle: "wool-coat",
      description: "A warm wool coat",
    });
    expect((await search("boot")).products).toHaveLength(0);
    expect((await search("wool")).products.map((p) => p.id)).toEqual([
      boots.id,
    ]);

    await deleteProductForStore(db, storeId, boots.id);
    expect((await search("wool")).products).toHaveLength(0);
  });

  test("does not index soft-deleted products", async () => {
    const deleted = await createProductForStore(
      db,
      storeId,
      createProductSchema.parse({
        title: "Archived Cotton Jacket",
        handle: "archived-cotton-jacket",
      })
    );
    expect((await search("jacket")).products.map((p) => p.title)).toEqual([
      "Archived Cotton Jacket",
    ]);
    await deleteProductForStore(db, storeId, deleted.id);
    expect((await search("jacket")).products).toHaveLength(0);
  });

  test("base search reads v2 base docs and rebuild repairs missing base FTS rows", async () => {
    const boots = (await search("boots")).products[0];
    expect(boots).toBeDefined();

    // Remove only the v2 base FTS row; the v2 content/doc row and the legacy
    // product_search index stay intact.
    await env.DB.prepare(
      `INSERT INTO product_search_localized (
         product_search_localized, rowid, title, subtitle, description, handle
       )
       SELECT 'delete', d.id, c.title, c.subtitle, c.description, c.handle
       FROM product_search_doc d
       JOIN product_search_doc_content c ON c.rowid = d.id
       WHERE d.store_id = ?
         AND d.product_id = ?
         AND d.locale = ''`
    )
      .bind(storeId, boots.id)
      .run();

    const legacy = await env.DB.prepare(
      `SELECT count(*) AS n
       FROM product_search
       JOIN product p ON p.rowid = product_search.rowid
       WHERE product_search MATCH ?
         AND p.store_id = ?
         AND p.id = ?`
    )
      .bind("boots", storeId, boots.id)
      .first<{ n: number }>();
    expect(legacy!.n).toBe(1);

    // Base, admin-filtered and localized-fallback reads all use v2 base docs,
    // so the stale legacy row cannot make the product searchable.
    expect((await search("boots")).products).toHaveLength(0);
    const adminBase = await listProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "boots" },
      { status: "published" }
    );
    expect(adminBase.products).toHaveLength(0);
    const fallback = await searchProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "boots" },
      { locale: "fr" }
    );
    expect(fallback.products).toHaveLength(0);

    const rebuilt = await rebuildAllProductSearchDocsForStore(db, storeId);
    expect(rebuilt.products).toBeGreaterThanOrEqual(1);

    expect((await search("boots")).products.map((p) => p.id)).toEqual([
      boots.id,
    ]);
    const adminAfter = await listProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "boots" },
      { status: "published" }
    );
    expect(adminAfter.products.map((p) => p.id)).toEqual([boots.id]);
    const fallbackAfter = await searchProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "boots" },
      { locale: "fr" }
    );
    expect(fallbackAfter.products.map((p) => p.id)).toEqual([boots.id]);
  });
});
