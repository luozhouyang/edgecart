import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import {
  ensureDefaultSalesChannel,
  product,
  productSalesChannel,
  store,
} from "../../packages/commerce/src/index.ts";
import {
  loadStorefrontPageDataCoherently,
  storefrontRevision,
} from "../../apps/edgecart/src/server/storefront-snapshot.server.ts";
import { resetDatabase, seedPricedVariant, testDb } from "./helpers";

beforeEach(async () => {
  await resetDatabase();
});

describe("storefront snapshot revision", () => {
  it("is stable while the catalog is unchanged", async () => {
    const { storeId } = await seedPricedVariant();
    const db = testDb();

    expect(await storefrontRevision(db, storeId)).toBe(
      await storefrontRevision(db, storeId)
    );
  });

  it("changes when a catalog row changes", async () => {
    const { storeId, productId } = await seedPricedVariant();
    const db = testDb();
    const before = await storefrontRevision(db, storeId);

    await db
      .update(product)
      .set({
        title: "Renamed",
        updatedAt: new Date(Date.now() + 5_000),
      })
      .where(eq(product.id, productId));

    expect(await storefrontRevision(db, storeId)).not.toBe(before);
  });

  it("changes when a link table changes", async () => {
    const { storeId, productId } = await seedPricedVariant();
    const db = testDb();
    const before = await storefrontRevision(db, storeId);
    const channel = await ensureDefaultSalesChannel(db, storeId);

    await db.insert(productSalesChannel).values({
      productId,
      salesChannelId: channel.id,
    });

    expect(await storefrontRevision(db, storeId)).not.toBe(before);
  });

  it("ignores writes in another store", async () => {
    const { storeId } = await seedPricedVariant();
    const db = testDb();
    const before = await storefrontRevision(db, storeId);

    await db.insert(store).values({
      id: "str_snapshot_other",
      name: "Other store",
      handle: "other-store",
      status: "active",
    });
    await db.insert(product).values({
      id: "prod_snapshot_other",
      storeId: "str_snapshot_other",
      title: "Other product",
      handle: "other-product",
      status: "published",
    });

    expect(await storefrontRevision(db, storeId)).toBe(before);
  });

  it("reloads the page when a write lands during the read", async () => {
    const { storeId, productId } = await seedPricedVariant();
    const db = testDb();
    let loads = 0;

    const value = await loadStorefrontPageDataCoherently(
      db,
      storeId,
      async () => {
        loads += 1;
        if (loads === 1) {
          await db
            .update(product)
            .set({
              title: "Renamed during read",
              updatedAt: new Date(Date.now() + 5_000),
            })
            .where(eq(product.id, productId));
        }
        return loads;
      }
    );

    expect(value).toBe(2);
    expect(loads).toBe(2);
  });
});
