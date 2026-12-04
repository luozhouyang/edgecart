import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { ensureDefaultSalesChannel, product, productSalesChannel, salesChannel, store, storeCurrency, storeMember } from "../../packages/commerce/src/index.ts";
import { loadIndexPageData, loadProductPageData } from "../../apps/edgecart/src/server/storefront-page-data.server.ts";
import { resetDatabase, seedPricedVariant, testDb } from "./helpers";

async function seedStorefront() {
  const seeded = await seedPricedVariant();
  const { db, storeId, regionId } = seeded;
  await db.update(store).set({ defaultRegionId: regionId });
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

  it("loads a product page by handle and hides unpublished products", async () => {
    const seeded = await seedStorefront();
    const db = testDb();
    await db.update(product).set({ status: "draft" }).where(eq(product.id, seeded.productId));
    expect(
      await loadProductPageData(db, { locale: null, handle: "test-product" })
    ).toBeNull();
  });
});
