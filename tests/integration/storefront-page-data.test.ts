import { beforeEach, describe, expect, it } from "vitest";
import { ensureDefaultSalesChannel, productSalesChannel, store, storeCurrency, storeMember } from "../../packages/commerce/src/index.ts";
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
    expect(data.productCount).toBeGreaterThan(0);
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
});
