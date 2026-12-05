import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ensureDefaultSalesChannel,
  product,
  productCategory,
  productCategoryProduct,
  productCollection,
  productSalesChannel,
  salesChannel,
  store,
  storeCurrency,
  storeMember,
} from "../../packages/commerce/src/index.ts";
import {
  loadIndexPageData,
  loadProductPageData,
  loadTaxonomyPageData,
} from "../../apps/edgecart/src/server/storefront-page-data.server.ts";
import { themePreviewSecret } from "../../apps/edgecart/src/server/bindings.ts";
import { createStorefrontReadToken } from "../../apps/edgecart/src/server/storefront-read-token.ts";
import { resetDatabase, seedPricedVariant, testDb } from "./helpers";

async function seedStorefront() {
  const seeded = await seedPricedVariant();
  const { db, storeId, regionId } = seeded;
  await db
    .update(store)
    .set({ defaultRegionId: regionId, description: "A test storefront" });
  await db.insert(storeCurrency).values({
    id: "scur_page",
    storeId,
    currencyCode: "usd",
    isDefault: true,
  });
  const channel = await ensureDefaultSalesChannel(db, storeId);
  await db.insert(productSalesChannel).values({
    productId: seeded.productId,
    salesChannelId: channel.id,
  });
  await db.insert(salesChannel).values({
    id: "sc_hidden",
    storeId,
    name: "Wholesale",
  });
  await db.insert(product).values({
    id: "prod_hidden_channel",
    storeId,
    title: "Hidden channel product",
    handle: "hidden-channel-product",
    status: "published",
  });
  await db.insert(productSalesChannel).values({
    productId: "prod_hidden_channel",
    salesChannelId: "sc_hidden",
  });
  await db.insert(storeMember).values({
    id: "stmem_page",
    storeId,
    userId: "user_owner",
    role: "owner",
  });
  return seeded;
}

beforeEach(async () => {
  await resetDatabase();
});

describe("storefront page data", () => {
  it("loads the home page products, categories and collections", async () => {
    const seeded = await seedStorefront();
    const data = await loadIndexPageData(testDb(), {
      locale: null,
      limit: 24,
    });
    expect(data.products.map((product) => product.id)).toContain(
      seeded.productId
    );
    expect(data.products.map((product) => product.id)).not.toContain(
      "prod_hidden_channel"
    );
    expect(Array.isArray(data.categories)).toBe(true);
    expect(Array.isArray(data.collections)).toBe(true);
    expect(data.productCount).toBe(1);
    expect(data.pageSize).toBe(24);
    expect(data.description).toBe("A test storefront");
  });

  it("reuses a signed read context instead of resolving store config again", async () => {
    const seeded = await seedStorefront();
    const db = testDb();
    const channel = await ensureDefaultSalesChannel(db, seeded.storeId);
    const token = await createStorefrontReadToken(
      themePreviewSecret(undefined),
      {
        v: 1,
        kind: "storefront-read",
        storeId: seeded.storeId,
        salesChannelIds: [channel.id],
        regionId: seeded.regionId,
        currencyCode: "usd",
        locale: "de-DE",
        storeName: "Token Store",
        storeDescription: "Read context only",
        exp: Date.now() + 60_000,
      }
    );

    const data = await loadIndexPageData(db, {
      locale: null,
      limit: 24,
      readContext: token,
    });
    expect(data.title).toBe("Token Store");
    expect(data.description).toBe("Read context only");
    expect(data.products.map((entry) => entry.id)).toContain(
      seeded.productId
    );
  });

  it("falls back to database resolution for an invalid read context", async () => {
    await seedStorefront();
    const data = await loadIndexPageData(testDb(), {
      locale: null,
      limit: 24,
      readContext: "not-a-token",
    });
    expect(data.title).toBe("Test store");
  });

  it("resolves the request host when the read context is missing", async () => {
    await seedStorefront();
    const db = testDb();
    await db.insert(store).values({
      id: "str_second",
      name: "Second store",
      handle: "second-store",
      domain: "other.example.com",
      status: "active",
    });
    await db.insert(storeMember).values({
      id: "stmem_second",
      storeId: "str_second",
      userId: "user_owner_second",
      role: "owner",
    });

    const data = await loadIndexPageData(db, {
      locale: null,
      limit: 24,
      readContext: "not-a-token",
      host: "other.example.com",
    });
    expect(data.title).toBe("Second store");
    expect(data.products).toEqual([]);
  });

  it("loads a product by handle and returns null for missing products", async () => {
    const seeded = await seedStorefront();
    const data = await loadProductPageData(testDb(), {
      locale: null,
      handle: "test-product",
    });
    expect(data?.product.id).toBe(seeded.productId);
    expect(
      await loadProductPageData(testDb(), {
        locale: null,
        handle: "missing",
      })
    ).toBeNull();
  });

  it("loads a collection page by handle with its products", async () => {
    const seeded = await seedStorefront();
    const db = testDb();
    await db.insert(productCollection).values({
      id: "col_summer",
      storeId: seeded.storeId,
      title: "Summer",
      handle: "summer",
    });
    await db
      .update(product)
      .set({ collectionId: "col_summer" })
      .where(eq(product.id, seeded.productId));

    const data = await loadTaxonomyPageData(db, {
      locale: null,
      kind: "collection",
      handle: "summer",
    });
    expect(data?.title).toBe("Summer");
    expect(data?.products.map((product) => product.id)).toContain(
      seeded.productId
    );
  });

  it("returns null for an unknown collection", async () => {
    await seedStorefront();
    expect(
      await loadTaxonomyPageData(testDb(), {
        locale: null,
        kind: "collection",
        handle: "missing",
      })
    ).toBeNull();
  });

  it("loads an empty collection instead of treating it as missing", async () => {
    const seeded = await seedStorefront();
    const db = testDb();
    await db.insert(productCollection).values({
      id: "col_empty",
      storeId: seeded.storeId,
      title: "Empty",
      handle: "empty",
    });

    const data = await loadTaxonomyPageData(db, {
      locale: null,
      kind: "collection",
      handle: "empty",
    });
    expect(data?.title).toBe("Empty");
    expect(data?.products).toEqual([]);
    expect(data?.productCount).toBe(0);
    expect(data?.pageSize).toBe(24);
  });

  it("loads a category page by handle with its products", async () => {
    const seeded = await seedStorefront();
    const db = testDb();
    await db.insert(productCategory).values({
      id: "cat_tops",
      storeId: seeded.storeId,
      name: "Tops",
      handle: "tops",
      description: "Everything for the top half",
    });
    await db.insert(productCategoryProduct).values({
      productId: seeded.productId,
      categoryId: "cat_tops",
    });

    const data = await loadTaxonomyPageData(db, {
      locale: null,
      kind: "category",
      handle: "tops",
    });
    expect(data?.title).toBe("Tops");
    expect(data?.description).toBe("Everything for the top half");
    expect(data?.products.map((entry) => entry.id)).toContain(
      seeded.productId
    );
    expect(data?.pageSize).toBe(24);
  });

  it("finds an exact taxonomy handle beyond the fuzzy-search cap", async () => {
    const seeded = await seedStorefront();
    const db = testDb();
    const categories = Array.from({ length: 101 }, (_, index) => ({
      id: index === 0 ? "cat_target" : `cat_match_${index}`,
      storeId: seeded.storeId,
      name: index === 0 ? "Target" : `Target ${index}`,
      handle: index === 0 ? "target" : `target-${index}`,
      createdAt: new Date(index * 1000),
    }));
    for (let index = 0; index < categories.length; index += 5) {
      await db
        .insert(productCategory)
        .values(categories.slice(index, index + 5));
      await db.insert(productCategoryProduct).values(
        categories.slice(index, index + 5).map((category) => ({
          productId: seeded.productId,
          categoryId: category.id,
        }))
      );
    }

    const data = await loadTaxonomyPageData(db, {
      locale: null,
      kind: "category",
      handle: "target",
    });
    expect(data?.taxonomyId).toBe("cat_target");
    expect(data?.products.map((entry) => entry.id)).toContain(
      seeded.productId
    );
  });

  it("loads a product page by handle and hides unpublished products", async () => {
    const seeded = await seedStorefront();
    const db = testDb();
    await db
      .update(product)
      .set({ status: "draft" })
      .where(eq(product.id, seeded.productId));
    expect(
      await loadProductPageData(db, { locale: null, handle: "test-product" })
    ).toBeNull();
  });
});
