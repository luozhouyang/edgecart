import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import {
  applyProductTranslationsForStore,
  createProductForStore,
  deleteProductForStore,
  deleteTranslationForStore,
  listTranslationsForStore,
  rebuildAllProductSearchDocsForStore,
  rebuildProductLocaleSearchDocs,
  rebuildProductSearchDoc,
  searchProductsForStore,
  store,
  upsertTranslationsForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { createProductSchema } from "../../packages/api-schemas/src/index.ts";
import {
  buildProductLocaleSearchDocStatements,
  buildProductSearchDocStatements,
} from "../../packages/commerce-catalog/src/catalog/search.ts";
import { resetDatabase, testDb } from "./helpers";

let db: CommerceDatabase;
const storeId = "str_search_docs";
const otherStoreId = "str_search_docs_other";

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
    name: `Search docs store ${id}`,
    handle: `search-docs-store-${id.replaceAll("_", "-")}`,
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

async function translateProduct(
  productId: string,
  locale: string,
  translations: Record<string, string>,
  targetStoreId = storeId
) {
  return await upsertTranslationsForStore(db, targetStoreId, {
    entityType: "product",
    entityId: productId,
    locale,
    translations: translations as never,
  });
}

async function findDoc(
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

async function findContent(rowid: number): Promise<SearchContentRow | null> {
  return await env.DB.prepare(
    "SELECT rowid, title, subtitle, description, handle FROM product_search_doc_content WHERE rowid = ?"
  )
    .bind(rowid)
    .first<SearchContentRow>();
}

async function countDocs(
  productId: string,
  locale?: string
): Promise<number> {
  const result = locale
    ? await env.DB.prepare(
        "SELECT count(*) AS n FROM product_search_doc WHERE product_id = ? AND locale = ?"
      )
        .bind(productId, locale)
        .first<{ n: number }>()
    : await env.DB.prepare(
        "SELECT count(*) AS n FROM product_search_doc WHERE product_id = ?"
      )
        .bind(productId)
        .first<{ n: number }>();
  return result!.n;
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

async function removeFtsRow(docId: number): Promise<void> {
  const content = await findContent(docId);
  expect(content).not.toBeNull();
  await env.DB.prepare(
    `INSERT INTO product_search_localized (
       product_search_localized, rowid, title, subtitle, description, handle
     ) VALUES ('delete', ?, ?, ?, ?, ?)`
  )
    .bind(
      docId,
      content!.title,
      content!.subtitle,
      content!.description,
      content!.handle
    )
    .run();
}

async function assertFtsIntegrity(): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO product_search_localized(product_search_localized) VALUES('integrity-check')"
  ).run();
}

beforeEach(async () => {
  await resetDatabase();
  db = testDb();
  await seedStore();
});

describe("product search document rebuild helpers", () => {
  test("upserting a product translation indexes a locale document and leaves the base unchanged", async () => {
    const created = await createProduct({
      title: "Blue Cotton Shirt",
      subtitle: "Summer collection",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
    });
    const baseDoc = await findDoc(created.id, "");
    expect(baseDoc).not.toBeNull();
    const baseContent = await findContent(baseDoc!.id);

    const translations = await translateProduct(created.id, "fr", {
      title: "Chaussures",
    });
    expect(translations).toHaveLength(1);
    expect(translations[0]).toMatchObject({
      entityType: "product",
      entityId: created.id,
      locale: "fr",
      field: "title",
      value: "Chaussures",
    });

    const frDoc = await findDoc(created.id, "fr");
    expect(frDoc).not.toBeNull();
    expect(frDoc!.id).not.toBe(baseDoc!.id);
    expect(frDoc!.store_id).toBe(storeId);
    expect(frDoc!.product_id).toBe(created.id);
    expect(frDoc!.locale).toBe("fr");

    expect(await findContent(frDoc!.id)).toEqual({
      rowid: frDoc!.id,
      title: "Chaussures",
      subtitle: "Summer collection",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
    });

    expect(await matchLocalized("Chaussures", "fr")).toEqual([created.id]);
    expect(await matchLocalized("Chaussures", "")).toEqual([]);
    expect(await matchLocalized("cotton", "")).toEqual([created.id]);
    expect(await findDoc(created.id, "")).toMatchObject({
      id: baseDoc!.id,
      locale: "",
    });
    expect(await findContent(baseDoc!.id)).toEqual(baseContent);
  });

  test("direct translation callers trim locales and reject blank or overlong locales", async () => {
    const created = await createProduct({
      title: "Locale Guard Shirt",
      handle: "locale-guard-shirt",
    });

    for (const invalidLocale of ["", "   ", "é".repeat(21)]) {
      await expect(
        translateProduct(created.id, invalidLocale, { title: "Invalide" })
      ).rejects.toMatchObject({ type: "invalid_data" });
    }

    const invalidRows = await env.DB.prepare(
      "SELECT count(*) AS n FROM translation WHERE store_id = ? AND entity_type = 'product' AND entity_id = ?"
    )
      .bind(storeId, created.id)
      .first<{ n: number }>();
    expect(invalidRows!.n).toBe(0);

    const translations = await translateProduct(created.id, "  fr  ", {
      title: "Chemise",
    });
    expect(translations).toHaveLength(1);
    expect(translations[0]).toMatchObject({
      entityType: "product",
      entityId: created.id,
      locale: "fr",
      field: "title",
      value: "Chemise",
    });

    const frDoc = await findDoc(created.id, "fr");
    expect(frDoc).not.toBeNull();
    expect(frDoc!.locale).toBe("fr");
    expect(await matchLocalized("Chemise", "fr")).toEqual([created.id]);
    const otherLocaleDocs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE product_id = ? AND locale <> '' AND locale <> 'fr'"
    )
      .bind(created.id)
      .first<{ n: number }>();
    expect(otherLocaleDocs!.n).toBe(0);

    const listed = await listTranslationsForStore(db, storeId, {
      entityType: "product",
      entityId: created.id,
      locale: "  fr  ",
    });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.locale).toBe("fr");

    const search = await searchProductsForStore(
      db,
      storeId,
      { limit: 20, offset: 0, q: "Chemise" },
      { locale: "fr" }
    );
    expect(search.count).toBe(1);
    expect(search.products[0]?.id).toBe(created.id);

    const [translated] = await applyProductTranslationsForStore(
      db,
      storeId,
      "  fr  ",
      [created]
    );
    expect(translated?.title).toBe("Chemise");
  });

  test("deleting a translation removes the locale document and leaves other locales intact", async () => {
    const created = await createProduct({
      title: "Leather Hiking Boots",
      description: "Waterproof boots for the trail",
      handle: "leather-hiking-boots",
    });
    const frTranslations = await translateProduct(created.id, "fr", {
      title: "Bottes de randonnee",
    });
    await translateProduct(created.id, "de", {
      title: "Wanderstiefel",
    });

    const frDoc = await findDoc(created.id, "fr");
    const deDoc = await findDoc(created.id, "de");
    expect(frDoc).not.toBeNull();
    expect(deDoc).not.toBeNull();
    expect(await matchLocalized("Bottes", "fr")).toEqual([created.id]);
    expect(await matchLocalized("Wanderstiefel", "de")).toEqual([created.id]);

    await deleteTranslationForStore(db, storeId, frTranslations[0].id);

    expect(await findDoc(created.id, "fr")).toBeNull();
    expect(await findContent(frDoc!.id)).toBeNull();
    expect(await matchLocalized("Bottes", "fr")).toEqual([]);
    expect(await matchLocalized("randonnee", "fr")).toEqual([]);
    expect(await countDocs(created.id, "fr")).toBe(0);

    expect(await findDoc(created.id, "de")).toMatchObject({
      id: deDoc!.id,
    });
    expect(await matchLocalized("Wanderstiefel", "de")).toEqual([created.id]);
    expect(await matchLocalized("boots", "")).toEqual([created.id]);
  });

  test("deleting one translated field keeps the locale document with base fallback", async () => {
    const created = await createProduct({
      title: "Trail Jacket",
      description: "Waterproof shell",
      handle: "trail-jacket",
    });
    const translations = await translateProduct(created.id, "fr", {
      title: "Veste",
      description: "Coque impermeable",
    });
    const frDoc = await findDoc(created.id, "fr");
    expect(frDoc).not.toBeNull();
    expect(await matchLocalized("impermeable", "fr")).toEqual([created.id]);

    const descriptionTranslation = translations.find(
      (entry) => entry.field === "description"
    );
    expect(descriptionTranslation).toBeDefined();
    await deleteTranslationForStore(db, storeId, descriptionTranslation!.id);

    expect(await findDoc(created.id, "fr")).toMatchObject({
      id: frDoc!.id,
    });
    expect(await findContent(frDoc!.id)).toEqual({
      rowid: frDoc!.id,
      title: "Veste",
      subtitle: "",
      description: "Waterproof shell",
      handle: "trail-jacket",
    });
    expect(await matchLocalized("impermeable", "fr")).toEqual([]);
    expect(await matchLocalized("waterproof", "fr")).toEqual([created.id]);
    expect(await matchLocalized("Veste", "fr")).toEqual([created.id]);

    const titleTranslation = translations.find(
      (entry) => entry.field === "title"
    );
    await deleteTranslationForStore(db, storeId, titleTranslation!.id);
    expect(await findDoc(created.id, "fr")).toBeNull();
    expect(await findContent(frDoc!.id)).toBeNull();
    expect(await matchLocalized("Veste", "fr")).toEqual([]);
    expect(await countDocs(created.id, "fr")).toBe(0);
  });

  test("updating a translation re-indexes the locale document", async () => {
    const created = await createProduct({
      title: "Running Shoes",
      handle: "running-shoes",
    });
    await translateProduct(created.id, "fr", {
      title: "Chaussures de course",
    });
    const frDoc = await findDoc(created.id, "fr");
    expect(frDoc).not.toBeNull();
    expect(await matchLocalized("Chaussures", "fr")).toEqual([created.id]);

    const updated = await translateProduct(created.id, "fr", {
      title: "Baskets",
      description: "Semelles legeres",
    });
    expect(
      updated.filter((entry) => entry.field === "title")
    ).toHaveLength(1);
    expect(updated.find((entry) => entry.field === "title")?.value).toBe(
      "Baskets"
    );

    expect(await countDocs(created.id, "fr")).toBe(1);
    expect(await findDoc(created.id, "fr")).toMatchObject({
      id: frDoc!.id,
    });
    expect(await findContent(frDoc!.id)).toMatchObject({
      title: "Baskets",
      description: "Semelles legeres",
    });
    expect(await matchLocalized("Chaussures", "fr")).toEqual([]);
    expect(await matchLocalized("Baskets", "fr")).toEqual([created.id]);
    expect(await matchLocalized("legeres", "fr")).toEqual([created.id]);

    const baseDoc = await findDoc(created.id, "");
    expect(await findContent(baseDoc!.id)).toMatchObject({
      title: "Running Shoes",
      handle: "running-shoes",
    });
    expect(await matchLocalized("Running", "")).toEqual([created.id]);
  });

  test("translation fallback indexes base subtitle description and handle fields", async () => {
    const created = await createProduct({
      title: "Wool Coat",
      subtitle: "Winter layer",
      description: "Warm merino wool",
      handle: "wool-coat",
    });
    await translateProduct(created.id, "fr", {
      subtitle: "Couche hiver",
    });
    const frDoc = await findDoc(created.id, "fr");
    expect(frDoc).not.toBeNull();
    expect(await findContent(frDoc!.id)).toEqual({
      rowid: frDoc!.id,
      title: "Wool Coat",
      subtitle: "Couche hiver",
      description: "Warm merino wool",
      handle: "wool-coat",
    });

    expect(await matchLocalized("hiver", "fr")).toEqual([created.id]);
    expect(await matchLocalized("merino", "fr")).toEqual([created.id]);
    expect(await matchLocalized("wool", "fr")).toEqual([created.id]);
    expect(await matchLocalized("coat", "fr")).toEqual([created.id]);
    expect(await matchLocalized("layer", "fr")).toEqual([]);

    const baseDoc = await findDoc(created.id, "");
    expect(await findContent(baseDoc!.id)).toMatchObject({
      title: "Wool Coat",
      subtitle: "Winter layer",
    });
    expect(await matchLocalized("layer", "")).toEqual([created.id]);
  });

  test("full rebuild repairs a missing FTS row and stays store scoped", async () => {
    await seedStore(otherStoreId);
    const first = await createProduct({
      title: "Shoes",
      description: "Everyday shoes",
      handle: "shoes",
    });
    const second = await createProduct({
      title: "Coat",
      description: "Winter coat",
      handle: "coat",
    });
    const other = await createProduct(
      {
        title: "Other Shoes",
        description: "Other store shoes",
        handle: "other-shoes",
      },
      otherStoreId
    );

    await translateProduct(first.id, "fr", { title: "Chaussures" });
    await translateProduct(second.id, "fr", { title: "Bottes" });
    await translateProduct(other.id, "fr", { title: "Chaussures" }, otherStoreId);

    expect(await matchLocalized("Chaussures", "fr")).toEqual([first.id]);
    expect(await matchLocalized("Bottes", "fr")).toEqual([second.id]);
    expect(await matchLocalized("Chaussures", "fr", otherStoreId)).toEqual([
      other.id,
    ]);

    const frDoc = await findDoc(first.id, "fr");
    expect(frDoc).not.toBeNull();
    await removeFtsRow(frDoc!.id);
    expect(await matchLocalized("Chaussures", "fr")).toEqual([]);
    expect(await findContent(frDoc!.id)).not.toBeNull();
    await assertFtsIntegrity();

    const result = await rebuildAllProductSearchDocsForStore(db, storeId);
    expect(result).toEqual({ products: 2, locales: 2 });

    expect(await matchLocalized("Chaussures", "fr")).toEqual([first.id]);
    expect(await matchLocalized("Bottes", "fr")).toEqual([second.id]);
    expect(await matchLocalized("shoes", "")).toEqual([first.id]);
    expect(await matchLocalized("coat", "")).toEqual([second.id]);
    expect(await matchLocalized("Chaussures", "fr", otherStoreId)).toEqual([
      other.id,
    ]);
    expect(await matchLocalized("Other", "", otherStoreId)).toEqual([other.id]);
    expect(await matchLocalized("Other", "")).toEqual([]);
    await assertFtsIntegrity();
  });

  test("locale-scoped rebuild only touches that locale and returns counts", async () => {
    const first = await createProduct({
      title: "Shoes",
      description: "Everyday shoes",
      handle: "shoes",
    });
    const second = await createProduct({
      title: "Coat",
      description: "Winter coat",
      handle: "coat",
    });

    await translateProduct(first.id, "fr", { title: "Chaussures" });
    await translateProduct(first.id, "de", { title: "Schuhe" });
    await translateProduct(second.id, "fr", { title: "Manteau" });
    await translateProduct(second.id, "de", { title: "Mantel" });

    const firstFr = await findDoc(first.id, "fr");
    const firstDe = await findDoc(first.id, "de");
    const secondFr = await findDoc(second.id, "fr");
    const secondDe = await findDoc(second.id, "de");
    expect(firstFr).not.toBeNull();
    expect(firstDe).not.toBeNull();
    expect(secondFr).not.toBeNull();
    expect(secondDe).not.toBeNull();

    await removeFtsRow(firstFr!.id);
    await removeFtsRow(firstDe!.id);
    expect(await matchLocalized("Chaussures", "fr")).toEqual([]);
    expect(await matchLocalized("Schuhe", "de")).toEqual([]);

    // Simulate drift: remove the fr translation row directly, leaving a stale
    // locale document that the locale-scoped rebuild must clean up.
    await env.DB.prepare(
      "DELETE FROM translation WHERE store_id = ? AND entity_type = 'product' AND entity_id = ? AND locale = 'fr'"
    )
      .bind(storeId, second.id)
      .run();

    const localeResult = await rebuildAllProductSearchDocsForStore(db, storeId, {
      locale: "fr",
    });
    expect(localeResult).toEqual({ products: 1, locales: 2 });

    expect(await matchLocalized("Chaussures", "fr")).toEqual([first.id]);
    expect(await findDoc(second.id, "fr")).toBeNull();
    expect(await findContent(secondFr!.id)).toBeNull();
    expect(await matchLocalized("Manteau", "fr")).toEqual([]);

    // The de locale was not part of the scoped rebuild, so its missing FTS
    // rows remain broken until a full rebuild repairs them.
    expect(await matchLocalized("Schuhe", "de")).toEqual([]);
    expect(await matchLocalized("Mantel", "de")).toEqual([second.id]);

    const fullResult = await rebuildAllProductSearchDocsForStore(db, storeId);
    expect(fullResult).toEqual({ products: 2, locales: 3 });

    expect(await matchLocalized("Chaussures", "fr")).toEqual([first.id]);
    expect(await matchLocalized("Schuhe", "de")).toEqual([first.id]);
    expect(await matchLocalized("Mantel", "de")).toEqual([second.id]);
    expect(await matchLocalized("Schuhe", "fr")).toEqual([]);
    await assertFtsIntegrity();
  });

  test("soft-deleted products lose locale documents and restore rebuilds them", async () => {
    const created = await createProduct({
      title: "Soft Delete Shoes",
      description: "A light shoe",
      handle: "soft-delete-shoes",
    });
    await translateProduct(created.id, "fr", { title: "Chaussures" });
    const frDoc = await findDoc(created.id, "fr");
    expect(frDoc).not.toBeNull();
    expect(await matchLocalized("Chaussures", "fr")).toEqual([created.id]);

    await deleteProductForStore(db, storeId, created.id);

    // The product UPDATE trigger clears locale docs; rebuilding while deleted
    // must not recreate them.
    expect(await findDoc(created.id, "fr")).toBeNull();
    await rebuildProductLocaleSearchDocs(db, storeId, created.id);
    expect(await findDoc(created.id, "fr")).toBeNull();
    expect(await matchLocalized("Chaussures", "fr")).toEqual([]);

    const whileDeleted = await rebuildAllProductSearchDocsForStore(db, storeId);
    expect(whileDeleted).toEqual({ products: 1, locales: 0 });
    expect(await findDoc(created.id, "fr")).toBeNull();

    await env.DB.prepare(
      "UPDATE product SET deleted_at = NULL WHERE id = ? AND store_id = ?"
    )
      .bind(created.id, storeId)
      .run();
    await rebuildProductLocaleSearchDocs(db, storeId, created.id);

    const restored = await findDoc(created.id, "fr");
    expect(restored).not.toBeNull();
    expect(await matchLocalized("Chaussures", "fr")).toEqual([created.id]);
    expect(await findContent(restored!.id)).toMatchObject({
      title: "Chaussures",
      description: "A light shoe",
      handle: "soft-delete-shoes",
    });
  });

  test("rebuildProductSearchDoc repairs docs and handles missing products", async () => {
    const created = await createProduct({
      title: "Repair Test",
      description: "Repairable item",
      handle: "repair-test",
    });
    await translateProduct(created.id, "fr", { title: "Reparation" });
    const baseDoc = await findDoc(created.id, "");
    const frDoc = await findDoc(created.id, "fr");
    expect(baseDoc).not.toBeNull();
    expect(frDoc).not.toBeNull();

    await removeFtsRow(baseDoc!.id);
    await removeFtsRow(frDoc!.id);
    expect(await matchLocalized("Repair", "")).toEqual([]);
    expect(await matchLocalized("Reparation", "fr")).toEqual([]);

    await rebuildProductSearchDoc(db, storeId, created.id, "");
    await rebuildProductSearchDoc(db, storeId, created.id, "fr");
    expect(await matchLocalized("Repair", "")).toEqual([created.id]);
    expect(await matchLocalized("Reparation", "fr")).toEqual([created.id]);
    await assertFtsIntegrity();

    // Simulate a doc whose content row disappeared while the FTS row remains.
    // Rebuilding must move to a fresh doc id instead of issuing an invalid
    // contentless delete, so stale terms can never join to the new document.
    await env.DB.prepare(
      "DELETE FROM product_search_doc_content WHERE rowid = ?"
    )
      .bind(frDoc!.id)
      .run();
    expect(await findContent(frDoc!.id)).toBeNull();
    await translateProduct(created.id, "fr", { title: "Nouveau" });
    const repairedFr = await findDoc(created.id, "fr");
    expect(repairedFr).not.toBeNull();
    expect(repairedFr!.id).not.toBe(frDoc!.id);
    expect(await findContent(repairedFr!.id)).toMatchObject({
      title: "Nouveau",
    });
    expect(await matchLocalized("Reparation", "fr")).toEqual([]);
    expect(await matchLocalized("Nouveau", "fr")).toEqual([created.id]);
    await assertFtsIntegrity();

    await rebuildProductSearchDoc(db, storeId, "prod_missing_doc", "fr");
    const missingDocs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE product_id = 'prod_missing_doc'"
    ).first<{ n: number }>();
    expect(missingDocs!.n).toBe(0);

    const orphanTranslations = await translateProduct(
      "prod_missing_doc",
      "fr",
      { title: "Introuvable" }
    );
    expect(orphanTranslations).toHaveLength(1);
    const orphanDocs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE product_id = 'prod_missing_doc'"
    ).first<{ n: number }>();
    expect(orphanDocs!.n).toBe(0);
    await deleteTranslationForStore(db, storeId, orphanTranslations[0].id);
    expect(await matchLocalized("Introuvable", "fr")).toEqual([]);
  });

  test("translation writes and document maintenance commit or roll back together", async () => {
    const created = await createProduct({
      title: "Atomic Jacket",
      handle: "atomic-jacket",
    });

    await env.DB.prepare(
      `CREATE TRIGGER test_fail_search_doc_content
       BEFORE INSERT ON product_search_doc_content
       BEGIN
         SELECT RAISE(ABORT, 'boom');
       END`
    ).run();
    try {
      await expect(
        translateProduct(created.id, "fr", { title: "Veste atomique" })
      ).rejects.toThrow();
    } finally {
      await env.DB.prepare(
        "DROP TRIGGER IF EXISTS test_fail_search_doc_content"
      ).run();
    }

    const translationCount = await env.DB.prepare(
      "SELECT count(*) AS n FROM translation WHERE store_id = ? AND entity_type = 'product' AND entity_id = ? AND locale = 'fr'"
    )
      .bind(storeId, created.id)
      .first<{ n: number }>();
    expect(translationCount!.n).toBe(0);
    expect(await findDoc(created.id, "fr")).toBeNull();
    expect(await matchLocalized("Veste", "fr")).toEqual([]);
    expect(await findDoc(created.id, "")).not.toBeNull();

    await translateProduct(created.id, "fr", { title: "Veste atomique" });
    expect(await findDoc(created.id, "fr")).not.toBeNull();
    expect(await matchLocalized("Veste", "fr")).toEqual([created.id]);
  });

  test("rebuildProductLocaleSearchDocs removes stale locale docs without translations", async () => {
    const created = await createProduct({
      title: "Stale Locale Doc",
      handle: "stale-locale-doc",
    });
    const translations = await translateProduct(created.id, "fr", {
      title: "Document obsolète",
    });
    const frDoc = await findDoc(created.id, "fr");
    expect(frDoc).not.toBeNull();

    await env.DB.prepare(
      "DELETE FROM translation WHERE id = ? AND store_id = ?"
    )
      .bind(translations[0].id, storeId)
      .run();

    // The document still exists from the direct translation delete.
    expect(await findDoc(created.id, "fr")).not.toBeNull();
    await rebuildProductLocaleSearchDocs(db, storeId, created.id);
    expect(await findDoc(created.id, "fr")).toBeNull();
    expect(await findContent(frDoc!.id)).toBeNull();
    expect(await matchLocalized("Document", "fr")).toEqual([]);
    expect(await findDoc(created.id, "")).not.toBeNull();
  });

  test("non-product translations are unaffected and cross-store deletes are rejected", async () => {
    await seedStore(otherStoreId);
    const created = await createProduct({
      title: "Scoped Jacket",
      handle: "scoped-jacket",
    });
    const productTranslations = await translateProduct(created.id, "fr", {
      title: "Veste",
    });
    const productDoc = await findDoc(created.id, "fr");
    expect(productDoc).not.toBeNull();

    const categoryTranslations = await upsertTranslationsForStore(db, storeId, {
      entityType: "product_category",
      entityId: "pcat_untranslated_docs",
      locale: "fr",
      translations: { name: "Nom traduit" } as never,
    });
    expect(categoryTranslations).toHaveLength(1);
    const categoryDocs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE product_id = ?"
    )
      .bind("pcat_untranslated_docs")
      .first<{ n: number }>();
    expect(categoryDocs!.n).toBe(0);

    await expect(
      deleteTranslationForStore(db, otherStoreId, productTranslations[0].id)
    ).rejects.toMatchObject({
      type: "not_found",
      message: "Translation not found",
    });
    expect(await findDoc(created.id, "fr")).toMatchObject({
      id: productDoc!.id,
    });
    expect(await matchLocalized("Veste", "fr")).toEqual([created.id]);

    await deleteTranslationForStore(db, storeId, categoryTranslations[0].id);
    expect(await matchLocalized("Veste", "fr")).toEqual([created.id]);
    const categoryRows = await env.DB.prepare(
      "SELECT count(*) AS n FROM translation WHERE id = ?"
    )
      .bind(categoryTranslations[0].id)
      .first<{ n: number }>();
    expect(categoryRows!.n).toBe(0);
  });

  test("deleting a translation rolls back when document removal fails", async () => {
    const created = await createProduct({
      title: "Rollback Boots",
      handle: "rollback-boots",
    });
    const translations = await translateProduct(created.id, "fr", {
      title: "Bottes",
    });
    const frDoc = await findDoc(created.id, "fr");
    expect(frDoc).not.toBeNull();
    const frContent = await findContent(frDoc!.id);

    await env.DB.prepare(
      `CREATE TRIGGER test_fail_search_doc_delete
       BEFORE DELETE ON product_search_doc_content
       BEGIN
         SELECT RAISE(ABORT, 'delete boom');
       END`
    ).run();
    try {
      await expect(
        deleteTranslationForStore(db, storeId, translations[0].id)
      ).rejects.toThrow();
    } finally {
      await env.DB.prepare(
        "DROP TRIGGER IF EXISTS test_fail_search_doc_delete"
      ).run();
    }

    const translationCount = await env.DB.prepare(
      "SELECT count(*) AS n FROM translation WHERE id = ? AND store_id = ?"
    )
      .bind(translations[0].id, storeId)
      .first<{ n: number }>();
    expect(translationCount!.n).toBe(1);
    expect(await findDoc(created.id, "fr")).toMatchObject({
      id: frDoc!.id,
    });
    expect(await findContent(frDoc!.id)).toEqual(frContent);
    expect(await matchLocalized("Bottes", "fr")).toEqual([created.id]);
    await assertFtsIntegrity();

    await deleteTranslationForStore(db, storeId, translations[0].id);
    expect(await findDoc(created.id, "fr")).toBeNull();
    expect(await findContent(frDoc!.id)).toBeNull();
    expect(await matchLocalized("Bottes", "fr")).toEqual([]);
    await assertFtsIntegrity();
  });

  test("concurrent field upserts and deletes keep locale documents consistent", async () => {
    const created = await createProduct({
      title: "Cotton Jacket",
      description: "Old description",
      handle: "cotton-jacket",
    });

    const [titleResult, descriptionResult] = await Promise.all([
      translateProduct(created.id, "fr", { title: "Veste" }),
      translateProduct(created.id, "fr", { description: "Tissu chaud" }),
    ]);
    const titleTranslation = titleResult.find(
      (entry) => entry.field === "title"
    );
    const descriptionTranslation = descriptionResult.find(
      (entry) => entry.field === "description"
    );
    expect(titleTranslation).toBeDefined();
    expect(descriptionTranslation).toBeDefined();

    const frDoc = await findDoc(created.id, "fr");
    expect(frDoc).not.toBeNull();
    expect(await findContent(frDoc!.id)).toEqual({
      rowid: frDoc!.id,
      title: "Veste",
      subtitle: "",
      description: "Tissu chaud",
      handle: "cotton-jacket",
    });
    expect(await matchLocalized("Veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("Tissu", "fr")).toEqual([created.id]);
    expect(await matchLocalized("Old", "fr")).toEqual([]);
    await assertFtsIntegrity();

    await Promise.all([
      deleteTranslationForStore(db, storeId, titleTranslation!.id),
      deleteTranslationForStore(db, storeId, descriptionTranslation!.id),
    ]);

    const translationCount = await env.DB.prepare(
      "SELECT count(*) AS n FROM translation WHERE store_id = ? AND entity_type = 'product' AND entity_id = ? AND locale = 'fr'"
    )
      .bind(storeId, created.id)
      .first<{ n: number }>();
    expect(translationCount!.n).toBe(0);
    expect(await findDoc(created.id, "fr")).toBeNull();
    expect(await findContent(frDoc!.id)).toBeNull();
    expect(await countDocs(created.id, "fr")).toBe(0);
    expect(await matchLocalized("Veste", "fr")).toEqual([]);
    expect(await matchLocalized("Tissu", "fr")).toEqual([]);
    expect(await matchLocalized("Cotton", "")).toEqual([created.id]);
    await assertFtsIntegrity();
  });

  test("rebuildAllProductSearchDocsForStore trims locales and rejects blank locales", async () => {
    const created = await createProduct({
      title: "Locale Trim Jacket",
      handle: "locale-trim-jacket",
    });
    await translateProduct(created.id, "fr", { title: "Veste" });

    await expect(
      rebuildAllProductSearchDocsForStore(db, storeId, { locale: "" })
    ).rejects.toMatchObject({ type: "invalid_data" });
    await expect(
      rebuildAllProductSearchDocsForStore(db, storeId, { locale: "   " })
    ).rejects.toMatchObject({ type: "invalid_data" });

    expect(await matchLocalized("Veste", "fr")).toEqual([created.id]);

    const result = await rebuildAllProductSearchDocsForStore(db, storeId, {
      locale: "  fr  ",
    });
    expect(result).toEqual({ products: 1, locales: 1 });
    expect(await matchLocalized("Veste", "fr")).toEqual([created.id]);
    expect(await findDoc(created.id, "")).not.toBeNull();
  });

  test("sync statements built before writes use live translation state", async () => {
    const created = await createProduct({
      title: "Live Jacket",
      description: "Base live description",
      handle: "live-jacket",
    });
    const titleId = "tr_test_live_title";
    const descriptionId = "tr_test_live_description";
    const insertTranslationSql = `INSERT INTO translation (
        id, store_id, entity_type, entity_id, locale, field, value, updated_at
      ) VALUES (?, ?, 'product', ?, 'fr', ?, ?, ?)
      ON CONFLICT(store_id, entity_type, entity_id, locale, field)
      DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`;
    const now = Date.now();

    // Build both batches before executing either write, mimicking two
    // concurrent requests that both prepared their document statements before
    // observing the other request's translation row.
    const titleBatch = [
      env.DB.prepare(insertTranslationSql).bind(
        titleId,
        storeId,
        created.id,
        "title",
        "Veste live",
        now
      ),
      ...buildProductSearchDocStatements(db, storeId, created.id, "fr"),
    ];
    const descriptionBatch = [
      env.DB.prepare(insertTranslationSql).bind(
        descriptionId,
        storeId,
        created.id,
        "description",
        "Tissu live",
        now
      ),
      ...buildProductSearchDocStatements(db, storeId, created.id, "fr"),
    ];

    await env.DB.batch(titleBatch);
    await env.DB.batch(descriptionBatch);

    const frDoc = await findDoc(created.id, "fr");
    expect(frDoc).not.toBeNull();
    expect(await findContent(frDoc!.id)).toEqual({
      rowid: frDoc!.id,
      title: "Veste live",
      subtitle: "",
      description: "Tissu live",
      handle: "live-jacket",
    });
    expect(await matchLocalized("Veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("Tissu", "fr")).toEqual([created.id]);
    await assertFtsIntegrity();

    const deleteSql = "DELETE FROM translation WHERE id = ? AND store_id = ?";
    const deleteTitleBatch = [
      env.DB.prepare(deleteSql).bind(titleId, storeId),
      ...buildProductSearchDocStatements(db, storeId, created.id, "fr"),
    ];
    const deleteDescriptionBatch = [
      env.DB.prepare(deleteSql).bind(descriptionId, storeId),
      ...buildProductSearchDocStatements(db, storeId, created.id, "fr"),
    ];
    await env.DB.batch(deleteTitleBatch);
    await env.DB.batch(deleteDescriptionBatch);

    expect(await findDoc(created.id, "fr")).toBeNull();
    expect(await findContent(frDoc!.id)).toBeNull();
    expect(await matchLocalized("Veste", "fr")).toEqual([]);
    expect(await matchLocalized("Tissu", "fr")).toEqual([]);
    expect(await matchLocalized("Live", "")).toEqual([created.id]);
    await assertFtsIntegrity();
  });

  test("all-locale rebuild statements built before writes use live translation state", async () => {
    const created = await createProduct({
      title: "Batch Live Jacket",
      description: "Base batch description",
      handle: "batch-live-jacket",
    });
    const now = Date.now();
    const insertTranslationSql = `INSERT INTO translation (
        id, store_id, entity_type, entity_id, locale, field, value, updated_at
      ) VALUES (?, ?, 'product', ?, ?, ?, ?, ?)`;
    const frTranslationId = "tr_test_all_locale_fr";
    const deTranslationId = "tr_test_all_locale_de";

    // Build the all-locale statements before either translation exists; they
    // read live rows at execution time and create both documents in one batch.
    const insertBatch = [
      env.DB.prepare(insertTranslationSql).bind(
        frTranslationId,
        storeId,
        created.id,
        "fr",
        "title",
        "Veste Batch",
        now
      ),
      env.DB.prepare(insertTranslationSql).bind(
        deTranslationId,
        storeId,
        created.id,
        "de",
        "title",
        "Jacke Batch",
        now
      ),
      ...buildProductLocaleSearchDocStatements(db, storeId, created.id),
    ];
    await env.DB.batch(insertBatch);

    const frDoc = await findDoc(created.id, "fr");
    const deDoc = await findDoc(created.id, "de");
    expect(frDoc).not.toBeNull();
    expect(deDoc).not.toBeNull();
    expect(await findContent(frDoc!.id)).toEqual({
      rowid: frDoc!.id,
      title: "Veste Batch",
      subtitle: "",
      description: "Base batch description",
      handle: "batch-live-jacket",
    });
    expect(await matchLocalized("Veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("Jacke", "de")).toEqual([created.id]);
    await assertFtsIntegrity();

    // Deleting one translation and rebuilding all locales in one batch keeps
    // the surviving locale doc id stable and removes the stale locale terms.
    const deleteBatch = [
      env.DB.prepare(
        "DELETE FROM translation WHERE id = ? AND store_id = ?"
      ).bind(deTranslationId, storeId),
      ...buildProductLocaleSearchDocStatements(db, storeId, created.id),
    ];
    await env.DB.batch(deleteBatch);

    expect(await findDoc(created.id, "fr")).toMatchObject({ id: frDoc!.id });
    expect(await findDoc(created.id, "de")).toBeNull();
    expect(await findContent(deDoc!.id)).toBeNull();
    expect(await matchLocalized("Veste", "fr")).toEqual([created.id]);
    expect(await matchLocalized("Jacke", "de")).toEqual([]);
    const staleDeTerms = await env.DB.prepare(
      "SELECT rowid FROM product_search_localized WHERE product_search_localized MATCH ? ORDER BY rowid"
    )
      .bind("Jacke")
      .all<{ rowid: number }>();
    expect(staleDeTerms.results).toEqual([]);
    await assertFtsIntegrity();
  });
});
