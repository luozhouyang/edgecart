import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  auditLog,
  createProductForStore,
  store,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { createProductSchema } from "../../packages/api-schemas/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, testDb } from "./helpers";

let db: CommerceDatabase;
const storeId = "str_search_rebuild";
const otherStoreId = "str_search_rebuild_other";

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

async function seedStore(id: string): Promise<void> {
  await db.insert(store).values({
    id,
    name: `Search store ${id}`,
    handle: id.replaceAll("_", "-"),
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

async function createTranslation(
  cookie: string,
  targetStoreId: string,
  productId: string,
  locale: string,
  translations: Record<string, string>
): Promise<void> {
  const response = await app.request(
    "http://localhost/api/translations",
    {
      method: "POST",
      headers: {
        cookie,
        "x-store-id": targetStoreId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        entityType: "product",
        entityId: productId,
        locale,
        translations,
      }),
    },
    env
  );
  expect(response.status).toBe(201);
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

async function matchDocs(
  match: string,
  locale: string,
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

async function removeSearchDoc(
  productId: string,
  locale: string,
  targetStoreId = storeId
): Promise<void> {
  const doc = await findDoc(productId, locale, targetStoreId);
  if (!doc) {
    return;
  }
  const content = await findContent(doc.id);
  if (content) {
    await env.DB.prepare(
      `INSERT INTO product_search_localized(
         product_search_localized, rowid, title, subtitle, description, handle
       ) VALUES('delete', ?, ?, ?, ?, ?)`
    )
      .bind(
        content.rowid,
        content.title,
        content.subtitle,
        content.description,
        content.handle
      )
      .run();
  }
  await env.DB.prepare(
    "DELETE FROM product_search_doc_content WHERE rowid = ?"
  )
    .bind(doc.id)
    .run();
  await env.DB.prepare("DELETE FROM product_search_doc WHERE id = ?")
    .bind(doc.id)
    .run();
}

async function removeFtsOnly(
  productId: string,
  locale: string,
  targetStoreId = storeId
): Promise<void> {
  const doc = await findDoc(productId, locale, targetStoreId);
  if (!doc) {
    return;
  }
  const content = await findContent(doc.id);
  if (!content) {
    return;
  }
  await env.DB.prepare(
    `INSERT INTO product_search_localized(
       product_search_localized, rowid, title, subtitle, description, handle
     ) VALUES('delete', ?, ?, ?, ?, ?)`
  )
    .bind(
      content.rowid,
      content.title,
      content.subtitle,
      content.description,
      content.handle
    )
    .run();
}

async function addRawDoc(
  productId: string,
  locale: string,
  fields: { title: string; handle: string },
  targetStoreId = storeId
): Promise<number> {
  await env.DB.prepare(
    "INSERT INTO product_search_doc (store_id, product_id, locale) VALUES (?, ?, ?)"
  )
    .bind(targetStoreId, productId, locale)
    .run();
  const doc = await findDoc(productId, locale, targetStoreId);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO product_search_doc_content (rowid, title, subtitle, description, handle) VALUES (?, ?, '', '', ?)"
    ).bind(doc!.id, fields.title, fields.handle),
    env.DB.prepare(
      "INSERT INTO product_search_localized (rowid, title, subtitle, description, handle) VALUES (?, ?, '', '', ?)"
    ).bind(doc!.id, fields.title, fields.handle),
  ]);
  return doc!.id;
}

async function rebuildRequest(
  cookie: string | undefined,
  targetStoreId: string | undefined,
  options: {
    body?: string | Record<string, unknown>;
    headers?: Record<string, string>;
  } = {}
): Promise<Response> {
  const headers = new Headers(options.headers);
  if (cookie !== undefined) {
    headers.set("cookie", cookie);
  }
  if (targetStoreId !== undefined) {
    headers.set("x-store-id", targetStoreId);
  }
  let body: string | undefined;
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body =
      typeof options.body === "string"
        ? options.body
        : JSON.stringify(options.body);
  }
  return await app.request(
    "http://localhost/api/admin/search/rebuild",
    { method: "POST", headers, body },
    env
  );
}

async function adminProductSearchIds(
  cookie: string,
  q: string,
  targetStoreId = storeId
): Promise<string[]> {
  const response = await app.request(
    `http://localhost/api/products?q=${encodeURIComponent(q)}&limit=20`,
    {
      method: "GET",
      headers: {
        cookie,
        "x-store-id": targetStoreId,
      },
    },
    env
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    products: { id: string }[];
  };
  return body.products.map((product) => product.id);
}

async function userId(email: string): Promise<string> {
  const row = await env.DB.prepare("SELECT id FROM user WHERE email = ?")
    .bind(email)
    .first<{ id: string }>();
  return row!.id;
}

beforeEach(async () => {
  await resetDatabase();
  db = testDb();
  await seedStore(storeId);
  await seedStore(otherStoreId);
});

describe("admin product search rebuild", () => {
  test("full rebuild restores base and localized search docs and records audit", async () => {
    const adminEmail = "search-admin@example.com";
    const adminCookie = await signUpAndSignIn(adminEmail);
    await addStoreMember(storeId, adminEmail, "admin");
    const adminId = await userId(adminEmail);

    const shirt = await createProduct({
      title: "Blue Cotton Shirt",
      subtitle: "Summer collection",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
    });
    const boots = await createProduct({
      title: "Leather Hiking Boots",
      description: "Waterproof boots for the trail",
      handle: "leather-hiking-boots",
    });
    await createTranslation(adminCookie, storeId, shirt.id, "fr", {
      title: "Chemise en coton",
      description: "Une chemise legere",
      handle: "chemise-coton",
    });

    expect(await matchDocs("cotton", "")).toEqual([shirt.id]);
    expect(await matchDocs("chemise", "fr")).toEqual([shirt.id]);
    expect(await matchDocs("boots", "")).toEqual([boots.id]);

    // Drift: remove only the base FTS terms (keeping doc/content) and
    // delete the localized doc/FTS rows entirely.
    const baseDocBefore = await findDoc(shirt.id, "");
    expect(baseDocBefore).not.toBeNull();
    await removeFtsOnly(shirt.id, "");
    await removeSearchDoc(shirt.id, "fr");
    expect(await matchDocs("cotton", "")).toEqual([]);
    expect(await matchDocs("chemise", "fr")).toEqual([]);
    expect(await findDoc(shirt.id, "")).not.toBeNull();
    expect(await findDoc(shirt.id, "fr")).toBeNull();

    const response = await rebuildRequest(adminCookie, storeId, {
      headers: {
        "x-request-id": "req-rebuild-full",
        "user-agent": "vitest-search-rebuild",
        "cf-connecting-ip": "203.0.113.7",
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ products: 2, locales: 1 });

    expect(await matchDocs("cotton", "")).toEqual([shirt.id]);
    expect(await matchDocs("chemise", "fr")).toEqual([shirt.id]);
    expect(await matchDocs("boots", "")).toEqual([boots.id]);

    const baseDoc = await findDoc(shirt.id, "");
    const frDoc = await findDoc(shirt.id, "fr");
    expect(baseDoc).not.toBeNull();
    expect(baseDoc!.id).toBe(baseDocBefore!.id);
    expect(frDoc).not.toBeNull();
    expect(await findContent(baseDoc!.id)).toMatchObject({
      title: "Blue Cotton Shirt",
      subtitle: "Summer collection",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
    });
    expect(await findContent(frDoc!.id)).toMatchObject({
      title: "Chemise en coton",
      subtitle: "Summer collection",
      description: "Une chemise legere",
      handle: "chemise-coton",
    });

    const docCounts = await env.DB.prepare(
      `SELECT
         sum(CASE WHEN locale = '' THEN 1 ELSE 0 END) AS base,
         sum(CASE WHEN locale = 'fr' THEN 1 ELSE 0 END) AS fr
       FROM product_search_doc
       WHERE store_id = ?`
    )
      .bind(storeId)
      .first<{ base: number; fr: number }>();
    expect(docCounts).toEqual({ base: 2, fr: 1 });

    const audits = await db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.resource, "search"), eq(auditLog.storeId, storeId))
      );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      storeId,
      actorId: adminId,
      actorType: "user",
      method: "POST",
      path: "/api/admin/search/rebuild",
      resource: "search",
      statusCode: 200,
      requestId: "req-rebuild-full",
      ip: "203.0.113.7",
      userAgent: "vitest-search-rebuild",
      metadata: { locale: null, products: 2, locales: 1 },
    });
    expect(
      await db
        .select()
        .from(auditLog)
        .where(eq(auditLog.storeId, otherStoreId))
    ).toHaveLength(0);

    // The route-level audit row suppresses the generic mutation row: exactly
    // one audit row exists for this request path.
    const pathAudits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.path, "/api/admin/search/rebuild"));
    expect(pathAudits).toHaveLength(1);
    expect(pathAudits[0]).toMatchObject({
      resource: "search",
      statusCode: 200,
    });
  });

  test("locale-scoped rebuild only rewrites that locale and removes stale docs", async () => {
    const adminEmail = "search-admin-locale@example.com";
    const adminCookie = await signUpAndSignIn(adminEmail);
    await addStoreMember(storeId, adminEmail, "admin");

    const shirt = await createProduct({
      title: "Blue Cotton Shirt",
      subtitle: "Summer collection",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
    });
    const boots = await createProduct({
      title: "Leather Hiking Boots",
      description: "Waterproof boots for the trail",
      handle: "leather-hiking-boots",
    });
    await createTranslation(adminCookie, storeId, shirt.id, "fr", {
      title: "Chemise en coton",
      handle: "chemise-coton",
    });

    // Drift: delete the base and fr docs for the shirt; add a stale fr doc
    // for the boots that has no translation backing it.
    await removeSearchDoc(shirt.id, "");
    await removeSearchDoc(shirt.id, "fr");
    const staleId = await addRawDoc(boots.id, "fr", {
      title: "Stale Boots",
      handle: "stale-boots",
    });
    expect(await matchDocs("stale", "fr")).toEqual([boots.id]);
    expect(await matchDocs("cotton", "")).toEqual([]);
    expect(await matchDocs("boots", "")).toEqual([boots.id]);

    const response = await rebuildRequest(adminCookie, storeId, {
      body: { locale: " fr " },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ products: 1, locales: 2 });

    // The fr locale is rebuilt and the stale fr doc removed.
    expect(await matchDocs("chemise", "fr")).toEqual([shirt.id]);
    expect(await matchDocs("stale", "fr")).toEqual([]);
    expect(await findDoc(boots.id, "fr")).toBeNull();
    const staleRow = await env.DB.prepare(
      "SELECT id FROM product_search_doc WHERE id = ?"
    )
      .bind(staleId)
      .first();
    expect(staleRow).toBeNull();

    // The base docs were not touched: the shirt base doc is still missing
    // while the boots base doc still matches.
    expect(await findDoc(shirt.id, "")).toBeNull();
    expect(await matchDocs("cotton", "")).toEqual([]);
    expect(await matchDocs("boots", "")).toEqual([boots.id]);

    // A whitespace-only body means a full rebuild and restores the base doc.
    const full = await rebuildRequest(adminCookie, storeId, {
      body: "  \n\t ",
    });
    expect(full.status).toBe(200);
    expect(await full.json()).toEqual({ products: 2, locales: 1 });
    expect(await matchDocs("cotton", "")).toEqual([shirt.id]);
    expect(await matchDocs("chemise", "fr")).toEqual([shirt.id]);

    const audits = await db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.resource, "search"), eq(auditLog.storeId, storeId))
      );
    expect(audits).toHaveLength(2);
    // The trimmed locale is recorded in the audit metadata.
    expect(
      audits.some(
        (row) =>
          row.metadata?.locale === "fr" &&
          row.metadata.products === 1 &&
          row.metadata.locales === 2
      )
    ).toBe(true);
    expect(
      audits.some(
        (row) =>
          row.metadata?.locale === null &&
          row.metadata.products === 2 &&
          row.metadata.locales === 1
      )
    ).toBe(true);
    const pathAudits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.path, "/api/admin/search/rebuild"));
    expect(pathAudits).toHaveLength(2);
    expect(pathAudits.every((row) => row.resource === "search")).toBe(true);
  });

  test("rejects invalid locale payloads and malformed bodies", async () => {
    const adminEmail = "search-admin-invalid@example.com";
    const adminCookie = await signUpAndSignIn(adminEmail);
    await addStoreMember(storeId, adminEmail, "admin");

    const invalidBodies: { name: string; body: string }[] = [
      { name: "empty locale", body: JSON.stringify({ locale: "" }) },
      { name: "blank locale", body: JSON.stringify({ locale: "   " }) },
      {
        name: "locale over 20 characters",
        body: JSON.stringify({ locale: "x".repeat(21) }),
      },
      { name: "non-string locale", body: JSON.stringify({ locale: 42 }) },
      { name: "unknown key", body: JSON.stringify({ local: "fr" }) },
      {
        name: "unknown key alongside locale",
        body: JSON.stringify({ locale: "fr", extra: true }),
      },
      { name: "malformed JSON", body: "{" },
      { name: "non-object JSON", body: "[]" },
    ];

    for (const { name, body } of invalidBodies) {
      const response = await rebuildRequest(adminCookie, storeId, { body });
      expect(response.status, name).toBe(400);
      const payload = (await response.json()) as { type?: string };
      expect(payload.type, name).toBe("invalid_data");
    }

    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.resource, "search"));
    expect(audits).toHaveLength(0);
    // Failed requests are still eligible for the generic mutation audit
    // (resource "admin" when present), but never write the explicit search row.
    const pathAudits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.path, "/api/admin/search/rebuild"));
    expect(pathAudits.filter((row) => row.resource === "search")).toHaveLength(0);
    expect(
      pathAudits.every(
        (row) => row.resource === "admin" && row.statusCode === 400
      )
    ).toBe(true);
  });

  test("validates multibyte locale length consistently with translation locales", async () => {
    const adminEmail = "search-admin-unicode@example.com";
    const adminCookie = await signUpAndSignIn(adminEmail);
    await addStoreMember(storeId, adminEmail, "admin");

    // 20 UTF-16 code units / 40 UTF-8 bytes is within the shared 20-char
    // locale limit used by translations.
    const locale = "é".repeat(20);
    const accepted = await rebuildRequest(adminCookie, storeId, {
      body: { locale },
    });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ products: 0, locales: 0 });

    const rejected = await rebuildRequest(adminCookie, storeId, {
      body: { locale: "é".repeat(21) },
    });
    expect(rejected.status).toBe(400);
    expect(((await rejected.json()) as { type?: string }).type).toBe(
      "invalid_data"
    );

    const audits = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.resource, "search"));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.metadata).toMatchObject({
      locale,
      products: 0,
      locales: 0,
    });
  });

  test("requires an admin session and scopes rebuild and audit to one store", async () => {
    const ownerAEmail = "search-owner-a@example.com";
    const ownerACookie = await signUpAndSignIn(ownerAEmail);
    await addStoreMember(storeId, ownerAEmail, "admin");
    const ownerAId = await userId(ownerAEmail);

    const ownerBEmail = "search-owner-b@example.com";
    const ownerBCookie = await signUpAndSignIn(ownerBEmail);
    await addStoreMember(otherStoreId, ownerBEmail, "admin");

    const viewerEmail = "search-viewer@example.com";
    const viewerCookie = await signUpAndSignIn(viewerEmail);
    await addStoreMember(storeId, viewerEmail, "viewer");

    const productA = await createProduct(
      { title: "Store A Lantern", handle: "store-a-lantern" },
      storeId
    );
    const productB = await createProduct(
      { title: "Store B Compass", handle: "store-b-compass" },
      otherStoreId
    );
    await createTranslation(ownerACookie, storeId, productA.id, "fr", {
      title: "Lanterne Magasin",
      handle: "lanterne-magasin",
    });
    await createTranslation(ownerBCookie, otherStoreId, productB.id, "fr", {
      title: "Boussole Magasin",
      handle: "boussole-magasin",
    });

    await removeSearchDoc(productA.id, "", storeId);
    await removeSearchDoc(productA.id, "fr", storeId);
    await removeSearchDoc(productB.id, "", otherStoreId);
    await removeSearchDoc(productB.id, "fr", otherStoreId);

    const missingStore = await rebuildRequest(ownerACookie, undefined);
    expect(missingStore.status).toBe(400);
    expect(((await missingStore.json()) as { type?: string }).type).toBe(
      "invalid_data"
    );

    const anonymous = await rebuildRequest(undefined, storeId);
    expect(anonymous.status).toBe(401);
    expect(((await anonymous.json()) as { type?: string }).type).toBe(
      "unauthorized"
    );

    const viewer = await rebuildRequest(viewerCookie, storeId);
    expect(viewer.status).toBe(404);
    expect(((await viewer.json()) as { type?: string }).type).toBe(
      "not_found"
    );

    // An admin of another store cannot rebuild this store.
    const crossStore = await rebuildRequest(ownerBCookie, storeId);
    expect(crossStore.status).toBe(404);
    expect(((await crossStore.json()) as { type?: string }).type).toBe(
      "not_found"
    );

    expect(await matchDocs("lantern", "", storeId)).toEqual([]);
    expect(await matchDocs("compass", "", otherStoreId)).toEqual([]);

    const response = await rebuildRequest(ownerACookie, storeId);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ products: 1, locales: 1 });

    expect(await matchDocs("lantern", "", storeId)).toEqual([productA.id]);
    expect(await matchDocs("lanterne", "fr", storeId)).toEqual([productA.id]);
    // Store B's docs stay broken and are not counted or audited.
    expect(await matchDocs("compass", "", otherStoreId)).toEqual([]);
    expect(await matchDocs("boussole", "fr", otherStoreId)).toEqual([]);
    expect(await findDoc(productB.id, "", otherStoreId)).toBeNull();
    expect(await findDoc(productB.id, "fr", otherStoreId)).toBeNull();

    const auditsA = await db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.resource, "search"), eq(auditLog.storeId, storeId))
      );
    expect(auditsA).toHaveLength(1);
    expect(auditsA[0]).toMatchObject({
      storeId,
      actorId: ownerAId,
      metadata: { locale: null, products: 1, locales: 1 },
    });
    const auditsB = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resource, "search"),
          eq(auditLog.storeId, otherStoreId)
        )
      );
    expect(auditsB).toHaveLength(0);
  });

  test("rebuild repairs base search used by admin product list API", async () => {
    const adminEmail = "search-admin-base-api@example.com";
    const adminCookie = await signUpAndSignIn(adminEmail);
    await addStoreMember(storeId, adminEmail, "admin");

    const shirt = await createProduct({
      title: "Blue Cotton Shirt",
      subtitle: "Summer collection",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
    });

    expect(await adminProductSearchIds(adminCookie, "cotton")).toEqual([
      shirt.id,
    ]);

    // Remove only the v2 base FTS terms; the doc/content row remains so a
    // rebuild repairs the base index in place.
    await removeFtsOnly(shirt.id, "");
    expect(await adminProductSearchIds(adminCookie, "cotton")).toEqual([]);

    const response = await rebuildRequest(adminCookie, storeId);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ products: 1, locales: 0 });
    expect(await adminProductSearchIds(adminCookie, "cotton")).toEqual([
      shirt.id,
    ]);
  });

  test("falls back to generic audit row when explicit search audit write fails", async () => {
    const adminEmail = "search-admin-audit-fallback@example.com";
    const adminCookie = await signUpAndSignIn(adminEmail);
    await addStoreMember(storeId, adminEmail, "admin");

    const shirt = await createProduct({
      title: "Blue Cotton Shirt",
      description: "A lightweight shirt for warm days",
      handle: "blue-cotton-shirt",
    });

    await env.DB.prepare(
      `CREATE TRIGGER fail_search_audit
       BEFORE INSERT ON audit_log
       WHEN NEW.resource = 'search'
       BEGIN
         SELECT RAISE(ABORT, 'search audit failed');
       END`
    ).run();

    try {
      const response = await rebuildRequest(adminCookie, storeId, {
        headers: { "x-request-id": "req-search-audit-fallback" },
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ products: 1, locales: 0 });

      const rows = await db
        .select()
        .from(auditLog)
        .where(eq(auditLog.path, "/api/admin/search/rebuild"));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        storeId,
        method: "POST",
        path: "/api/admin/search/rebuild",
        resource: "admin",
        statusCode: 200,
        requestId: "req-search-audit-fallback",
      });
      expect(rows[0]?.metadata ?? null).toBeNull();
      expect(rows.some((row) => row.resource === "search")).toBe(false);
    } finally {
      await env.DB.prepare("DROP TRIGGER IF EXISTS fail_search_audit").run();
    }
  });

  test("full rebuild paginates across more than 100 products and repairs all base docs", async () => {
    const adminEmail = "search-admin-bulk@example.com";
    const adminCookie = await signUpAndSignIn(adminEmail);
    await addStoreMember(storeId, adminEmail, "admin");

    const statements: D1PreparedStatement[] = [];
    for (let index = 0; index < 105; index += 1) {
      const id = `prod_bulk_${String(index).padStart(3, "0")}`;
      statements.push(
        env.DB.prepare(
          `INSERT INTO product (
             id, store_id, title, handle, status, description
           ) VALUES (?, ?, ?, ?, 'published', ?)`
        ).bind(
          id,
          storeId,
          `Bulk Search Product ${index}`,
          `bulk-search-product-${index}`,
          index === 104 ? "last bulk item" : "bulk item"
        )
      );
    }
    for (let index = 0; index < statements.length; index += 50) {
      await env.DB.batch(statements.slice(index, index + 50));
    }

    // Break every v2 base document and FTS row for the store.
    await env.DB.prepare(
      "INSERT INTO product_search_localized(product_search_localized) VALUES('delete-all')"
    ).run();
    await env.DB.prepare(
      "DELETE FROM product_search_doc_content WHERE rowid IN (SELECT id FROM product_search_doc WHERE store_id = ?)"
    )
      .bind(storeId)
      .run();
    await env.DB.prepare("DELETE FROM product_search_doc WHERE store_id = ?")
      .bind(storeId)
      .run();
    const before = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE store_id = ?"
    )
      .bind(storeId)
      .first<{ n: number }>();
    expect(before!.n).toBe(0);

    const response = await rebuildRequest(adminCookie, storeId);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ products: 105, locales: 0 });

    const docs = await env.DB.prepare(
      "SELECT count(*) AS n FROM product_search_doc WHERE store_id = ? AND locale = ''"
    )
      .bind(storeId)
      .first<{ n: number }>();
    expect(docs!.n).toBe(105);

    const matched = await matchDocs("bulk", "", storeId);
    expect(matched).toHaveLength(105);
    expect(matched[0]).toBe("prod_bulk_000");
    expect(matched[matched.length - 1]).toBe("prod_bulk_104");

    const lastDoc = await findDoc("prod_bulk_104", "");
    expect(lastDoc).not.toBeNull();
    expect(await findContent(lastDoc!.id)).toMatchObject({
      title: "Bulk Search Product 104",
      description: "last bulk item",
      handle: "bulk-search-product-104",
    });
  });
});
