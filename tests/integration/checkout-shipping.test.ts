import { beforeEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";

import {
  addCartShippingMethod,
  addLineItemToCart,
  cartLineItem,
  completeCartForStore,
  createCartForStore,
  updateCartForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

let db: CommerceDatabase;
let storeId = "";
let regionId = "";
let variantId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  regionId = seeded.regionId;
  variantId = seeded.variantId;
});

async function openCart() {
  const cart = await createCartForStore(db, storeId, [], {
    regionId: regionId,
    currencyCode: "usd",
    email: "buyer@example.com",
  });
  await updateCartForStore(db, storeId, cart.id, {
    shippingAddress: {
      address1: "1 Test Street",
      city: "Testville",
      countryCode: "US",
    },
  });
  return await addLineItemToCart(db, storeId, cart.id, {
    variantId: variantId,
    quantity: 1,
  });
}

describe("checkout shipping requirement", () => {
  test("rejects a shippable cart without a shipping method", async () => {
    const cart = await openCart();
    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
      })
    ).rejects.toMatchObject({
      type: "invalid_data",
      message: "A shipping method is required before checkout",
    });
  });

  test("completes once a shipping method is present", async () => {
    const cart = await openCart();
    await db
      .update(cartLineItem)
      .set({ unitPrice: 0 })
      .where(eq(cartLineItem.id, cart.items[0].id));
    await addCartShippingMethod(db, storeId, cart.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });

    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(order.total).toBe(0);
    expect(order.items).toHaveLength(1);
  });

  test("digital-only carts do not need a shipping method", async () => {
    const cart = await openCart();
    await db
      .update(cartLineItem)
      .set({ requiresShipping: false, unitPrice: 0 })
      .where(eq(cartLineItem.id, cart.items[0].id));

    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(order.total).toBe(0);
    expect(order.shipping_methods).toHaveLength(0);
  });

  test("gift cards are exempt even when the line flags shipping", async () => {
    const cart = await openCart();
    await db
      .update(cartLineItem)
      .set({ isGiftcard: true, unitPrice: 0 })
      .where(eq(cartLineItem.id, cart.items[0].id));

    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(order.total).toBe(0);
  });
});
