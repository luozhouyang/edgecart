import { beforeEach, describe, expect, test } from "vitest";

import {
  createProductForStore,
  deleteProductForStore,
  listProductsForStore,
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
});
