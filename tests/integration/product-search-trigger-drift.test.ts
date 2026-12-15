import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import {
  createProductForStore,
  deleteProductForStore,
  product,
  restoreProductForStore,
  store,
  updateProductForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { createProductSchema } from "../../packages/api-schemas/src/index.ts";
import { resetDatabase, testDb } from "./helpers";

let db: CommerceDatabase;
const storeId = "str_trigger_drift";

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

async function createProduct(input: {
  title: string;
  subtitle?: string;
  description?: string;
  handle: string;
}) {
  return await createProductForStore(
    db,
    storeId,
    createProductSchema.parse({ ...input, status: "published" })
  );
}

async function findBaseDoc(productId: string): Promise<SearchDocRow | null> {
  return await env.DB.prepare(
    "SELECT id, store_id, product_id, locale FROM product_search_doc WHERE store_id = ? AND product_id = ? AND locale = ''"
  )
    .bind(storeId, productId)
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
  locale = ""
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
    .bind(match, storeId, locale)
    .all<{ productId: string }>();
  return results.map((row) => row.productId);
}

async function rawMatchRowids(match: string): Promise<number[]> {
  const { results } = await env.DB.prepare(
    "SELECT rowid FROM product_search_localized WHERE product_search_localized MATCH ? ORDER BY rowid"
  )
    .bind(match)
    .all<{ rowid: number }>();
  return results.map((row) => row.rowid);
}

async function removeFtsRowForDoc(docId: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO product_search_localized (
       product_search_localized, rowid, title, subtitle, description, handle
     )
     SELECT 'delete', c.rowid, c.title, c.subtitle, c.description, c.handle
     FROM product_search_doc_content c
     WHERE c.rowid = ?`
  )
    .bind(docId)
    .run();
}

async function deleteContentRow(docId: number): Promise<void> {
  await env.DB.prepare(
    "DELETE FROM product_search_doc_content WHERE rowid = ?"
  )
    .bind(docId)
    .run();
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

async function assertFtsIntegrity(): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO product_search_localized(product_search_localized) VALUES('integrity-check')"
  ).run();
}

beforeEach(async () => {
  await resetDatabase();
  db = testDb();
  await db.insert(store).values({
    id: storeId,
    name: "Trigger drift store",
    handle: "trigger-drift-store",
  });
});

describe("product search trigger drift tolerance", () => {
  test("updating a product repairs a missing base FTS row without FTS errors", async () => {
    const created = await createProduct({
      title: "Cotton Shirt",
      description: "A light summer shirt",
      handle: "cotton-shirt",
    });
    const doc = await findBaseDoc(created.id);
    expect(doc).not.toBeNull();

    await removeFtsRowForDoc(doc!.id);
    expect(await rawMatchRowids("cotton")).toEqual([]);

    await updateProductForStore(db, storeId, created.id, {
      title: "Wool Coat",
      description: "A warm winter coat",
      handle: "wool-coat",
    });

    const updated = await findBaseDoc(created.id);
    expect(updated).not.toBeNull();
    expect(updated!.id).toBe(doc!.id);
    expect(await findContent(updated!.id)).toMatchObject({
      title: "Wool Coat",
      description: "A warm winter coat",
      handle: "wool-coat",
    });
    expect(await matchLocalized("wool")).toEqual([created.id]);
    expect(await matchLocalized("cotton")).toEqual([]);
    expect(await rawMatchRowids("shirt")).toEqual([]);
    expect(await rawMatchRowids("coat")).toEqual([updated!.id]);
    await assertFtsIntegrity();
  });

  test("soft delete and restore repair a missing base FTS row without FTS errors", async () => {
    const created = await createProduct({
      title: "Archive Jacket",
      description: "A light jacket",
      handle: "archive-jacket",
    });
    const doc = await findBaseDoc(created.id);
    expect(doc).not.toBeNull();
    await removeFtsRowForDoc(doc!.id);

    await deleteProductForStore(db, storeId, created.id);

    const afterDelete = await findBaseDoc(created.id);
    expect(afterDelete).not.toBeNull();
    expect(afterDelete!.id).toBe(doc!.id);
    expect(await findContent(afterDelete!.id)).toMatchObject({
      title: "Archive Jacket",
    });
    expect(await matchLocalized("jacket")).toEqual([created.id]);
    await assertFtsIntegrity();

    await removeFtsRowForDoc(afterDelete!.id);

    await restoreProductForStore(db, storeId, created.id);

    const afterRestore = await findBaseDoc(created.id);
    expect(afterRestore).not.toBeNull();
    expect(await findContent(afterRestore!.id)).toMatchObject({
      title: "Archive Jacket",
    });
    expect(await matchLocalized("jacket")).toEqual([created.id]);
    await assertFtsIntegrity();
  });

  test("updating a product retires a base doc with missing content instead of reusing stale terms", async () => {
    const created = await createProduct({
      title: "Vintage Leather Boots",
      description: "Old rugged boots",
      handle: "vintage-leather-boots",
    });
    const doc = await findBaseDoc(created.id);
    expect(doc).not.toBeNull();
    const oldDocId = doc!.id;

    await deleteContentRow(oldDocId);
    expect(await matchLocalized("vintage")).toEqual([created.id]);

    await updateProductForStore(db, storeId, created.id, {
      title: "Modern Canvas Sneakers",
      description: "Fresh lightweight sneakers",
      handle: "modern-canvas-sneakers",
    });

    const updated = await findBaseDoc(created.id);
    expect(updated).not.toBeNull();
    expect(updated!.id).not.toBe(oldDocId);
    const retired = await env.DB.prepare(
      "SELECT id FROM product_search_doc WHERE id = ?"
    )
      .bind(oldDocId)
      .first<{ id: number }>();
    expect(retired).toBeNull();
    expect(await findContent(updated!.id)).toMatchObject({
      title: "Modern Canvas Sneakers",
      description: "Fresh lightweight sneakers",
      handle: "modern-canvas-sneakers",
    });

    expect(await matchLocalized("vintage")).toEqual([]);
    expect(await matchLocalized("boots")).toEqual([]);
    expect(await matchLocalized("sneakers")).toEqual([created.id]);
    expect(await rawMatchRowids("vintage")).toEqual([oldDocId]);
    expect(await rawMatchRowids("vintage")).not.toContain(updated!.id);
    const joinableStale = await env.DB.prepare(
      `SELECT count(*) AS n
       FROM product_search_localized
       JOIN product_search_doc d ON d.id = product_search_localized.rowid
       WHERE product_search_localized MATCH 'vintage'`
    ).first<{ n: number }>();
    expect(joinableStale!.n).toBe(0);
    await assertFtsIntegrity();
  });

  test("clearing locale docs tolerates a missing locale FTS row", async () => {
    const created = await createProduct({
      title: "Drift Locale Shirt",
      description: "A regular shirt",
      handle: "drift-locale-shirt",
    });
    const localeDocId = await addLocaleDoc(created.id, "fr", {
      title: "Chemise Derivee",
      description: "Une chemise",
      handle: "chemise-derivee",
    });
    expect(await matchLocalized("derivee", "fr")).toEqual([created.id]);

    await removeFtsRowForDoc(localeDocId);

    await updateProductForStore(db, storeId, created.id, {
      title: "Updated Shirt",
      description: "An updated shirt",
      handle: "updated-shirt",
    });

    const localeDocs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE store_id = ? AND product_id = ? AND locale = 'fr'"
    )
      .bind(storeId, created.id)
      .first<{ n: number }>();
    expect(localeDocs!.n).toBe(0);
    const localeContent = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc_content WHERE rowid = ?"
    )
      .bind(localeDocId)
      .first<{ n: number }>();
    expect(localeContent!.n).toBe(0);
    expect(await matchLocalized("derivee", "fr")).toEqual([]);
    expect(await matchLocalized("updated")).toEqual([created.id]);
    await assertFtsIntegrity();
  });

  test("clearing locale docs retires missing locale content without stale joinable terms", async () => {
    const created = await createProduct({
      title: "Drift Locale Boot",
      description: "A regular boot",
      handle: "drift-locale-boot",
    });
    const localeDocId = await addLocaleDoc(created.id, "fr", {
      title: "Chaussures Anciennes",
      description: "Des chaussures",
      handle: "chaussures-anciennes",
    });

    await deleteContentRow(localeDocId);
    expect(await matchLocalized("chaussures", "fr")).toEqual([created.id]);

    await updateProductForStore(db, storeId, created.id, {
      title: "Updated Boot",
      description: "An updated boot",
      handle: "updated-boot",
    });

    expect(await matchLocalized("chaussures", "fr")).toEqual([]);
    const rawOld = await rawMatchRowids("chaussures");
    expect(rawOld).toEqual([localeDocId]);
    const localeDocs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE store_id = ? AND product_id = ? AND locale = 'fr'"
    )
      .bind(storeId, created.id)
      .first<{ n: number }>();
    expect(localeDocs!.n).toBe(0);
    await assertFtsIntegrity();
  });

  test("hard deleting a product tolerates missing FTS rows and broken docs", async () => {
    const missingFtsProductId = "prod_drift_delete_fts";
    await db.insert(product).values({
      id: missingFtsProductId,
      storeId,
      title: "Delete Drift Lamp",
      description: "A bright lamp",
      handle: "delete-drift-lamp",
    });
    const base = await findBaseDoc(missingFtsProductId);
    expect(base).not.toBeNull();
    const localeDocId = await addLocaleDoc(missingFtsProductId, "fr", {
      title: "Lampe Lumiere",
      description: "Une lampe",
      handle: "lampe-lumiere",
    });
    await removeFtsRowForDoc(base!.id);
    await removeFtsRowForDoc(localeDocId);

    await env.DB.prepare("DELETE FROM product WHERE id = ? AND store_id = ?")
      .bind(missingFtsProductId, storeId)
      .run();

    expect(await findBaseDoc(missingFtsProductId)).toBeNull();
    expect(await findContent(base!.id)).toBeNull();
    expect(await findContent(localeDocId)).toBeNull();
    await assertFtsIntegrity();

    const missingContentProductId = "prod_drift_delete_content";
    await db.insert(product).values({
      id: missingContentProductId,
      storeId,
      title: "Orphan Index Chair",
      description: "A wooden chair",
      handle: "orphan-index-chair",
    });
    const broken = await findBaseDoc(missingContentProductId);
    expect(broken).not.toBeNull();
    await deleteContentRow(broken!.id);
    expect(await rawMatchRowids("wooden")).toEqual([broken!.id]);

    await env.DB.prepare("DELETE FROM product WHERE id = ? AND store_id = ?")
      .bind(missingContentProductId, storeId)
      .run();

    expect(await findBaseDoc(missingContentProductId)).toBeNull();
    expect(await matchLocalized("wooden")).toEqual([]);
    await assertFtsIntegrity();
  });

  test("hard deleting a store tolerates missing FTS rows without FTS errors", async () => {
    const created = await createProduct({
      title: "Store Delete Boots",
      description: "A leather boot",
      handle: "store-delete-boots",
    });
    const base = await findBaseDoc(created.id);
    expect(base).not.toBeNull();
    const localeDocId = await addLocaleDoc(created.id, "fr", {
      title: "Bottes Supprimees",
      description: "Une botte",
      handle: "bottes-supprimees",
    });
    await removeFtsRowForDoc(base!.id);
    expect(await rawMatchRowids("bottes")).toEqual([localeDocId]);

    await env.DB.prepare("DELETE FROM store WHERE id = ?")
      .bind(storeId)
      .run();

    const docs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE store_id = ?"
    )
      .bind(storeId)
      .first<{ n: number }>();
    expect(docs!.n).toBe(0);
    const content = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc_content WHERE rowid IN (?, ?)"
    )
      .bind(base!.id, localeDocId)
      .first<{ n: number }>();
    expect(content!.n).toBe(0);
    expect(await rawMatchRowids("bottes")).toEqual([]);
    expect(await rawMatchRowids("supprimees")).toEqual([]);
    expect(await rawMatchRowids("leather")).toEqual([]);
    await assertFtsIntegrity();
  });
});
