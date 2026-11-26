import { beforeEach, describe, expect, test } from "vitest";

import {
  chunk,
  getStorefrontProduct,
  listStorefrontCategories,
  listStorefrontCollections,
  listStorefrontProducts,
  MAX_IN_ARRAY_SIZE,
  product,
  productCategory,
  productCategoryProduct,
  productCollection,
  productSalesChannel,
  salesChannel,
  translation,
  type CommerceDatabase,
  type ListParams,
  type StorefrontContext,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

/**
 * One id more than a single `inArray` chunk, so the product only matches
 * through the second chunk. Adding just one keeps the OR-ed channel predicate
 * below D1's 100-bound-parameter cap.
 */
const EXTRA_CHANNEL_COUNT = MAX_IN_ARRAY_SIZE + 1;
const MANY_CHANNEL_IDS = Array.from(
  { length: EXTRA_CHANNEL_COUNT },
  (_, index) => `sc_x_${index}`
);
const LAST_MANY_CHANNEL_ID = `sc_x_${EXTRA_CHANNEL_COUNT - 1}`;

beforeEach(async () => {
  await resetDatabase();
});

interface SeededVisibilityCatalog {
  db: CommerceDatabase;
  storeId: string;
  regionId: string;
  manyChannelIds: string[];
}

/**
 * Extends the priced-variant seed with the catalog graph storefront reads
 * need: sales channels, categories, collections, products, their links, and
 * German translations. Explicit timestamps keep `created_at` ordering
 * deterministic.
 */
async function seedVisibilityCatalog(): Promise<SeededVisibilityCatalog> {
  const seeded = await seedPricedVariant();
  const { db, storeId } = seeded;

  // Each channel row binds 4 values (id, store, name, disabled), so chunk at
  // 20 rows to stay under D1's 100 bound parameters per statement.
  const channelIds = ["sc1", "sc2", ...MANY_CHANNEL_IDS];
  for (const part of chunk(channelIds, 20)) {
    await db.insert(salesChannel).values(
      part.map((id) => ({ id, storeId, name: id }))
    );
  }

  await db.insert(productCollection).values([
    {
      id: "col1",
      storeId,
      title: "Summer",
      handle: "summer",
      createdAt: new Date(100),
    },
    {
      id: "col2",
      storeId,
      title: "Pants",
      handle: "pants-collection",
      createdAt: new Date(200),
    },
    {
      id: "col3",
      storeId,
      title: "Draft",
      handle: "draft-collection",
      createdAt: new Date(300),
    },
    {
      id: "col4",
      storeId,
      title: "Hats",
      handle: "hats-collection",
      createdAt: new Date(400),
    },
    {
      id: "col5",
      storeId,
      title: "Empty",
      handle: "empty-collection",
      createdAt: new Date(500),
    },
  ]);

  await db.insert(productCategory).values([
    {
      id: "c1",
      storeId,
      name: "Cat A",
      description: "Original A",
      handle: "cat-a",
      createdAt: new Date(100),
    },
    {
      id: "c2",
      storeId,
      name: "Cat B",
      handle: "cat-b",
      createdAt: new Date(200),
    },
    {
      id: "c3",
      storeId,
      name: "Draft Cat",
      handle: "draft-cat",
      createdAt: new Date(300),
    },
    {
      id: "c4",
      storeId,
      name: "Empty Cat",
      handle: "empty-cat",
      createdAt: new Date(400),
    },
    {
      id: "c5",
      storeId,
      name: "Internal Cat",
      handle: "internal-cat",
      isInternal: true,
      createdAt: new Date(500),
    },
    {
      id: "c6",
      storeId,
      name: "Inactive Cat",
      handle: "inactive-cat",
      isActive: false,
      createdAt: new Date(600),
    },
  ]);

  // p3 is published but linked to no channel, so it stays invisible too.
  await db.insert(product).values([
    {
      id: "p1",
      storeId,
      title: "Shirt",
      handle: "shirt",
      status: "published",
      collectionId: "col1",
      createdAt: new Date(100),
    },
    {
      id: "p2",
      storeId,
      title: "Pants",
      handle: "pants",
      status: "published",
      collectionId: "col2",
      createdAt: new Date(200),
    },
    {
      id: "p3",
      storeId,
      title: "Hat",
      handle: "hat",
      status: "published",
      collectionId: "col4",
      createdAt: new Date(300),
    },
    {
      id: "p4",
      storeId,
      title: "Socks",
      handle: "socks",
      status: "draft",
      collectionId: "col3",
      createdAt: new Date(400),
    },
  ]);

  await db.insert(productCategoryProduct).values([
    { productId: "p1", categoryId: "c1" },
    { productId: "p2", categoryId: "c2" },
    { productId: "p4", categoryId: "c3" },
    { productId: "p1", categoryId: "c5" },
    { productId: "p1", categoryId: "c6" },
  ]);

  await db.insert(productSalesChannel).values([
    { productId: "p1", salesChannelId: "sc1" },
    { productId: "p2", salesChannelId: "sc2" },
    { productId: "p4", salesChannelId: "sc1" },
    // Only reachable through the caller's second chunk of channel ids.
    { productId: "p2", salesChannelId: LAST_MANY_CHANNEL_ID },
  ]);

  await db.insert(translation).values([
    {
      id: "t1",
      storeId,
      entityType: "product",
      entityId: "p1",
      locale: "de",
      field: "title",
      value: "Hemd",
    },
    {
      id: "t2",
      storeId,
      entityType: "product_category",
      entityId: "c1",
      locale: "de",
      field: "name",
      value: "Oberteile",
    },
    {
      id: "t3",
      storeId,
      entityType: "product_category",
      entityId: "c1",
      locale: "de",
      field: "description",
      value: "Beschreibung",
    },
    {
      id: "t4",
      storeId,
      entityType: "product_category",
      entityId: "c1",
      locale: "de",
      field: "handle",
      value: "oberteile",
    },
    {
      id: "t5",
      storeId,
      entityType: "product_collection",
      entityId: "col1",
      locale: "de",
      field: "title",
      value: "Sommer",
    },
    {
      id: "t6",
      storeId,
      entityType: "product_collection",
      entityId: "col1",
      locale: "de",
      field: "handle",
      value: "sommer",
    },
  ]);

  return {
    db,
    storeId,
    regionId: seeded.regionId,
    manyChannelIds: MANY_CHANNEL_IDS,
  };
}

function listParams(): ListParams {
  return {
    limit: 20,
    offset: 0,
    order: { field: "created_at", direction: "asc" },
  };
}

/** Guest context: no buyer or groups, so buyer-scoped price rules fail closed. */
function context(
  regionId: string,
  salesChannelIds: string[]
): StorefrontContext {
  return {
    regionId,
    currencyCode: "usd",
    quantity: 1,
    customerId: null,
    customerGroupIds: [],
    salesChannelIds,
  };
}

describe("storefront sales-channel visibility", () => {
  test("product list only returns published products in the channel", async () => {
    const { db, storeId, regionId } = await seedVisibilityCatalog();

    const result = await listStorefrontProducts(
      db,
      storeId,
      listParams(),
      {},
      context(regionId, ["sc1"]),
      "de"
    );

    expect(result.products.map((entry) => entry.id)).toEqual(["p1"]);
    expect(result.count).toBe(1);
    expect(result.products[0]?.title).toBe("Hemd");
  });

  test("empty channel scope exposes nothing", async () => {
    const { db, storeId, regionId } = await seedVisibilityCatalog();

    const result = await listStorefrontProducts(
      db,
      storeId,
      listParams(),
      {},
      context(regionId, [])
    );

    expect(result.count).toBe(0);
    expect(result.products).toEqual([]);
  });

  test("channel ids beyond one chunk still match", async () => {
    const { db, storeId, regionId, manyChannelIds } =
      await seedVisibilityCatalog();

    const result = await listStorefrontProducts(
      db,
      storeId,
      listParams(),
      {},
      context(regionId, manyChannelIds)
    );

    expect(result.products.map((entry) => entry.id)).toEqual(["p2"]);
    expect(result.count).toBe(1);
  });

  test("category and channel filters intersect", async () => {
    const { db, storeId, regionId } = await seedVisibilityCatalog();

    const inChannel = await listStorefrontProducts(
      db,
      storeId,
      listParams(),
      { categoryId: "c1" },
      context(regionId, ["sc1"])
    );
    expect(inChannel.products.map((entry) => entry.id)).toEqual(["p1"]);

    // c2 holds p2, which is published but only in sc2.
    const otherChannel = await listStorefrontProducts(
      db,
      storeId,
      listParams(),
      { categoryId: "c2" },
      context(regionId, ["sc1"])
    );
    expect(otherChannel.count).toBe(0);
  });

  test("direct read hides products outside the caller channels", async () => {
    const { db, storeId, regionId } = await seedVisibilityCatalog();

    await expect(
      getStorefrontProduct(db, storeId, "p2", context(regionId, ["sc1"]))
    ).rejects.toMatchObject({ type: "not_found" });

    const visible = await getStorefrontProduct(
      db,
      storeId,
      "p1",
      context(regionId, ["sc1"]),
      "de"
    );
    expect(visible.title).toBe("Hemd");
    expect(visible.collection?.title).toBe("Sommer");
    expect(visible.collection?.handle).toBe("sommer");
    expect(
      visible.categories.find((category) => category.id === "c1")?.name
    ).toBe("Oberteile");
  });

  test("categories only include channel-visible products", async () => {
    const { db, storeId } = await seedVisibilityCatalog();

    const result = await listStorefrontCategories(
      db,
      storeId,
      listParams(),
      ["sc1"],
      "de"
    );

    expect(result.categories.map((category) => category.id)).toEqual(["c1"]);
    expect(result.count).toBe(1);
    expect(result.categories[0]?.name).toBe("Oberteile");
    expect(result.categories[0]?.handle).toBe("oberteile");
    expect(result.categories[0]?.description).toBe("Beschreibung");
  });

  test("collections only include channel-visible products", async () => {
    const { db, storeId } = await seedVisibilityCatalog();

    const result = await listStorefrontCollections(
      db,
      storeId,
      listParams(),
      ["sc1"],
      "de"
    );

    expect(result.collections.map((collection) => collection.id)).toEqual([
      "col1",
    ]);
    expect(result.count).toBe(1);
    expect(result.collections[0]?.title).toBe("Sommer");
    expect(result.collections[0]?.handle).toBe("sommer");
  });
});
