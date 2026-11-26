import { beforeEach, describe, expect, test } from "vitest";

import {
  cart,
  listPaymentCollectionsForStore,
  order,
  parseListParams,
  paymentCollection,
  store,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

beforeEach(async () => {
  await resetDatabase();
});

const listParams = parseListParams({}, { defaultLimit: 20 });

describe("listPaymentCollectionsForStore filters", () => {
  test("filters collections by order_id and cart_id", async () => {
    const { db, storeId } = await seedPricedVariant();

    await db.insert(cart).values([
      { id: "cart_filter", storeId, currencyCode: "usd" },
      { id: "cart_filter_2", storeId, currencyCode: "usd" },
      { id: "cart_other", storeId, currencyCode: "usd" },
    ] as never);
    await db.insert(order).values({
      id: "ord_filter",
      storeId,
      cartId: "cart_filter_2",
      displayId: 1,
      currencyCode: "usd",
    } as never);

    await db.insert(paymentCollection).values([
      {
        id: "paycol_cart",
        storeId,
        cartId: "cart_filter",
        currencyCode: "usd",
        amount: 1_000,
      },
      {
        id: "paycol_order",
        storeId,
        orderId: "ord_filter",
        cartId: "cart_filter_2",
        currencyCode: "usd",
        amount: 2_000,
      },
      {
        id: "paycol_other",
        storeId,
        cartId: "cart_other",
        currencyCode: "usd",
        amount: 3_000,
      },
    ] as never);

    const byCart = await listPaymentCollectionsForStore(
      db,
      storeId,
      listParams,
      { cartId: "cart_filter" }
    );
    expect(byCart.paymentCollections.map((row) => row.id)).toEqual([
      "paycol_cart",
    ]);
    // The count must apply the same filter as the rows, or the admin
    // pagination shows phantom pages.
    expect(byCart.count).toBe(1);

    const byOrder = await listPaymentCollectionsForStore(
      db,
      storeId,
      listParams,
      { orderId: "ord_filter" }
    );
    expect(byOrder.paymentCollections.map((row) => row.id)).toEqual([
      "paycol_order",
    ]);
    expect(byOrder.count).toBe(1);

    const all = await listPaymentCollectionsForStore(db, storeId, listParams);
    expect(all.count).toBe(3);
  });

  test("combines the cart filter with a status filter", async () => {
    const { db, storeId } = await seedPricedVariant();
    // One collection per cart is a unique index; use one cart per status.
    await db.insert(cart).values([
      { id: "cart_pending", storeId, currencyCode: "usd" },
      { id: "cart_authorized", storeId, currencyCode: "usd" },
    ] as never);
    await db.insert(paymentCollection).values([
      {
        id: "paycol_pending",
        storeId,
        cartId: "cart_pending",
        currencyCode: "usd",
        amount: 1_000,
        status: "awaiting",
      },
      {
        id: "paycol_authorized",
        storeId,
        cartId: "cart_authorized",
        currencyCode: "usd",
        amount: 1_000,
        status: "authorized",
      },
    ] as never);

    const result = await listPaymentCollectionsForStore(
      db,
      storeId,
      listParams,
      { cartId: "cart_authorized", status: "authorized" }
    );
    expect(result.paymentCollections.map((row) => row.id)).toEqual([
      "paycol_authorized",
    ]);
    expect(result.count).toBe(1);

    const mismatched = await listPaymentCollectionsForStore(
      db,
      storeId,
      listParams,
      { cartId: "cart_pending", status: "authorized" }
    );
    expect(mismatched.count).toBe(0);
  });

  test("still scopes results to the store", async () => {
    const { db, storeId } = await seedPricedVariant();

    await db.insert(cart).values({
      id: "cart_mine",
      storeId,
      currencyCode: "usd",
    } as never);
    await db.insert(store).values({
      id: "str_other",
      name: "Other store",
      handle: "other-store",
    });
    await db.insert(paymentCollection).values([
      {
        id: "paycol_mine",
        storeId,
        cartId: "cart_mine",
        currencyCode: "usd",
        amount: 1_000,
      },
      {
        id: "paycol_theirs",
        storeId: "str_other",
        cartId: "cart_mine",
        currencyCode: "usd",
        amount: 1_000,
      },
    ] as never);

    const result = await listPaymentCollectionsForStore(
      db,
      storeId,
      listParams,
      { cartId: "cart_mine" }
    );
    expect(result.paymentCollections.map((row) => row.id)).toEqual([
      "paycol_mine",
    ]);
  });
});
