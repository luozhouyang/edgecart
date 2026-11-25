import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import { drizzle } from "../packages/commerce/node_modules/drizzle-orm/sqlite-proxy/index.js";
import { CommerceError } from "../packages/commerce/src/common/errors.ts";
import type { CommerceDatabase } from "../packages/commerce/src/db.ts";
import type { ListParams } from "../packages/commerce/src/common/pagination.ts";
import {
  getStorefrontProduct,
  listStorefrontCategories,
  listStorefrontCollections,
  listStorefrontProducts,
  type StorefrontContext,
} from "../packages/commerce/src/services/storefront.ts";

/**
 * Runs the real storefront services against an in-memory SQLite database
 * through Drizzle's sqlite-proxy driver. This locks in the channel-scoping and
 * storefront translation behavior without needing a D1 binding.
 */
const DDL = `
  create table product (
    id text primary key not null,
    store_id text not null,
    title text not null,
    handle text not null,
    subtitle text,
    description text,
    is_giftcard integer default 0 not null,
    status text default 'draft' not null,
    thumbnail text,
    weight real,
    length real,
    height real,
    width real,
    origin_country text,
    hs_code text,
    mid_code text,
    material text,
    discountable integer default 1 not null,
    external_id text,
    type_id text,
    collection_id text,
    metadata text,
    created_at integer not null,
    updated_at integer not null,
    deleted_at integer
  );
  create table product_category (
    id text primary key not null,
    store_id text not null,
    name text not null,
    description text,
    handle text not null,
    mpath text,
    is_active integer default 1 not null,
    is_internal integer default 0 not null,
    rank integer default 0 not null,
    external_id text,
    parent_category_id text,
    metadata text,
    created_at integer not null,
    updated_at integer not null,
    deleted_at integer
  );
  create table product_category_product (
    product_id text not null,
    category_id text not null,
    primary key (product_id, category_id)
  );
  create table product_collection (
    id text primary key not null,
    store_id text not null,
    title text not null,
    handle text not null,
    external_id text,
    metadata text,
    created_at integer not null,
    updated_at integer not null,
    deleted_at integer
  );
  create table product_image (
    id text primary key not null,
    store_id text not null,
    product_id text not null,
    url text not null,
    rank integer default 0 not null,
    metadata text,
    created_at integer not null,
    updated_at integer not null,
    deleted_at integer
  );
  create table product_option (
    id text primary key not null,
    store_id text not null,
    product_id text,
    title text not null,
    is_exclusive integer default 0 not null,
    metadata text,
    created_at integer not null,
    updated_at integer not null,
    deleted_at integer
  );
  create table product_option_value (
    id text primary key not null,
    store_id text not null,
    option_id text not null,
    value text not null,
    rank integer default 0 not null,
    metadata text,
    created_at integer not null,
    updated_at integer not null,
    deleted_at integer
  );
  create table product_sales_channel (
    product_id text not null,
    sales_channel_id text not null,
    primary key (product_id, sales_channel_id)
  );
  create table product_tag (
    id text primary key not null,
    store_id text not null,
    value text not null,
    external_id text,
    metadata text,
    created_at integer not null,
    updated_at integer not null,
    deleted_at integer
  );
  create table product_tags (
    product_id text not null,
    tag_id text not null,
    primary key (product_id, tag_id)
  );
  create table product_type (
    id text primary key not null,
    store_id text not null,
    value text not null,
    external_id text,
    metadata text,
    created_at integer not null,
    updated_at integer not null,
    deleted_at integer
  );
  create table product_variant (
    id text primary key not null,
    store_id text not null,
    product_id text not null,
    title text not null,
    sku text,
    barcode text,
    ean text,
    upc text,
    allow_backorder integer default 0 not null,
    manage_inventory integer default 1 not null,
    hs_code text,
    origin_country text,
    mid_code text,
    material text,
    weight real,
    length real,
    height real,
    width real,
    metadata text,
    variant_rank integer default 0 not null,
    thumbnail text,
    created_at integer not null,
    updated_at integer not null,
    deleted_at integer
  );
  create table product_variant_option (
    variant_id text not null,
    option_value_id text not null,
    primary key (variant_id, option_value_id)
  );
  create table translation (
    id text primary key not null,
    store_id text not null,
    entity_type text not null,
    entity_id text not null,
    locale text not null,
    field text not null,
    value text not null,
    metadata text,
    created_at integer not null,
    updated_at integer not null
  );
`;

function seed(sqlite: DatabaseSync): void {
  const insertProduct = sqlite.prepare(`
    insert into product
      (id, store_id, title, handle, status, collection_id, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertProduct.run("p1", "store_1", "Shirt", "shirt", "published", "col1", 100, 100);
  insertProduct.run("p2", "store_1", "Pants", "pants", "published", "col2", 200, 200);
  insertProduct.run("p3", "store_1", "Hat", "hat", "published", "col4", 300, 300);
  insertProduct.run("p4", "store_1", "Socks", "socks", "draft", "col3", 400, 400);

  const linkChannel = sqlite.prepare(
    "insert into product_sales_channel (product_id, sales_channel_id) values (?, ?)"
  );
  linkChannel.run("p1", "sc1");
  linkChannel.run("p2", "sc2");
  linkChannel.run("p4", "sc1");

  // The second page of the caller's 90 channels must still find p2.
  linkChannel.run("p2", "sc_x_85");

  const insertCategory = sqlite.prepare(`
    insert into product_category
      (id, store_id, name, description, handle, is_active, is_internal, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertCategory.run("c1", "store_1", "Cat A", "Original A", "cat-a", 1, 0, 100, 100);
  insertCategory.run("c2", "store_1", "Cat B", null, "cat-b", 1, 0, 200, 200);
  insertCategory.run("c3", "store_1", "Draft Cat", null, "draft-cat", 1, 0, 300, 300);
  insertCategory.run("c4", "store_1", "Empty Cat", null, "empty-cat", 1, 0, 400, 400);
  insertCategory.run("c5", "store_1", "Internal Cat", null, "internal-cat", 1, 1, 500, 500);
  insertCategory.run("c6", "store_1", "Inactive Cat", null, "inactive-cat", 0, 0, 600, 600);

  const linkCategory = sqlite.prepare(
    "insert into product_category_product (product_id, category_id) values (?, ?)"
  );
  linkCategory.run("p1", "c1");
  linkCategory.run("p2", "c2");
  linkCategory.run("p4", "c3");
  linkCategory.run("p1", "c5");
  linkCategory.run("p1", "c6");

  const insertCollection = sqlite.prepare(`
    insert into product_collection
      (id, store_id, title, handle, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?)
  `);
  insertCollection.run("col1", "store_1", "Summer", "summer", 100, 100);
  insertCollection.run("col2", "store_1", "Pants", "pants-collection", 200, 200);
  insertCollection.run("col3", "store_1", "Draft", "draft-collection", 300, 300);
  insertCollection.run("col4", "store_1", "Hats", "hats-collection", 400, 400);
  insertCollection.run("col5", "store_1", "Empty", "empty-collection", 500, 500);

  const insertTranslation = sqlite.prepare(`
    insert into translation
      (id, store_id, entity_type, entity_id, locale, field, value, created_at, updated_at)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertTranslation.run("t1", "store_1", "product", "p1", "de", "title", "Hemd", 1, 1);
  insertTranslation.run("t2", "store_1", "product_category", "c1", "de", "name", "Oberteile", 1, 1);
  insertTranslation.run("t3", "store_1", "product_category", "c1", "de", "description", "Beschreibung", 1, 1);
  insertTranslation.run("t4", "store_1", "product_category", "c1", "de", "handle", "oberteile", 1, 1);
  insertTranslation.run("t5", "store_1", "product_collection", "col1", "de", "title", "Sommer", 1, 1);
  insertTranslation.run("t6", "store_1", "product_collection", "col1", "de", "handle", "sommer", 1, 1);
}

function listParams(): ListParams {
  return {
    limit: 20,
    offset: 0,
    order: { field: "created_at", direction: "asc" },
  };
}

function context(salesChannelIds: string[]): StorefrontContext {
  return {
    regionId: null,
    currencyCode: "usd",
    quantity: 1,
    salesChannelIds,
  };
}

test("storefront reads are scoped to publishable-key sales channels", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(DDL);
  seed(sqlite);

  const proxy = drizzle(async (sql, params, method) => {
    const statement = sqlite.prepare(sql);
    statement.setReturnArrays(true);
    if (method === "get") {
      return { rows: statement.get(...params) as unknown as unknown[] };
    }
    if (method === "run") {
      statement.run(...params);
      return { rows: [] };
    }
    return { rows: statement.all(...params) as unknown as unknown[][] };
  });
  const db = proxy as unknown as CommerceDatabase;

  await t.test("product list only returns published products in the channel", async () => {
    const result = await listStorefrontProducts(
      db,
      "store_1",
      listParams(),
      {},
      context(["sc1"]),
      "de"
    );

    assert.deepEqual(result.products.map((product) => product.id), ["p1"]);
    assert.equal(result.count, 1);
    assert.equal(result.products[0].title, "Hemd");
  });

  await t.test("empty channel scope exposes nothing", async () => {
    const result = await listStorefrontProducts(
      db,
      "store_1",
      listParams(),
      {},
      context([])
    );

    assert.equal(result.count, 0);
    assert.deepEqual(result.products, []);
  });

  await t.test("channel ids beyond one chunk still match", async () => {
    const manyChannels = Array.from(
      { length: 90 },
      (_, index) => `sc_x_${index}`
    );
    const result = await listStorefrontProducts(
      db,
      "store_1",
      listParams(),
      {},
      context(manyChannels)
    );

    assert.deepEqual(result.products.map((product) => product.id), ["p2"]);
    assert.equal(result.count, 1);
  });

  await t.test("category and channel filters intersect", async () => {
    const result = await listStorefrontProducts(
      db,
      "store_1",
      listParams(),
      { categoryId: "c1" },
      context(["sc1"])
    );
    assert.deepEqual(result.products.map((product) => product.id), ["p1"]);

    const otherChannel = await listStorefrontProducts(
      db,
      "store_1",
      listParams(),
      { categoryId: "c2" },
      context(["sc1"])
    );
    assert.equal(otherChannel.count, 0);
  });

  await t.test("direct read hides products outside the caller channels", async () => {
    await assert.rejects(
      getStorefrontProduct(db, "store_1", "p2", context(["sc1"])),
      (error: unknown) =>
        error instanceof CommerceError && error.type === "not_found"
    );

    const product = await getStorefrontProduct(
      db,
      "store_1",
      "p1",
      context(["sc1"]),
      "de"
    );
    assert.equal(product.title, "Hemd");
    assert.equal(product.collection?.title, "Sommer");
    assert.equal(product.collection?.handle, "sommer");
    assert.equal(
      product.categories.find((category) => category.id === "c1")?.name,
      "Oberteile"
    );
  });

  await t.test("categories only include channel-visible products", async () => {
    const result = await listStorefrontCategories(
      db,
      "store_1",
      listParams(),
      ["sc1"],
      "de"
    );

    assert.deepEqual(
      result.categories.map((category) => category.id),
      ["c1"]
    );
    assert.equal(result.count, 1);
    assert.equal(result.categories[0].name, "Oberteile");
    assert.equal(result.categories[0].handle, "oberteile");
    assert.equal(result.categories[0].description, "Beschreibung");
  });

  await t.test("collections only include channel-visible products", async () => {
    const result = await listStorefrontCollections(
      db,
      "store_1",
      listParams(),
      ["sc1"],
      "de"
    );

    assert.deepEqual(
      result.collections.map((collection) => collection.id),
      ["col1"]
    );
    assert.equal(result.count, 1);
    assert.equal(result.collections[0].title, "Sommer");
    assert.equal(result.collections[0].handle, "sommer");
  });

  sqlite.close();
});
