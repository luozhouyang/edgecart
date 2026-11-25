import { beforeEach, expect, test } from "vitest";

import {
  addLineItemToCart,
  createCartForStore,
  setCartCustomer,
} from "../../packages/commerce/src/index.ts";
import {
  resetDatabase,
  seedCustomerGroupPricing,
  seedPricedVariant,
} from "./helpers";

beforeEach(async () => {
  await resetDatabase();
});

test("cart line pricing applies a matching region price rule", async () => {
  const { db, storeId, regionId, variantId } = await seedPricedVariant();

  const cart = await createCartForStore(db, storeId, [], {
    region_id: regionId,
  });
  const updated = await addLineItemToCart(db, storeId, cart.id, {
    variant_id: variantId,
    quantity: 2,
  });

  expect(updated.items).toHaveLength(1);
  expect(updated.items[0].unit_price).toBe(4_000);
  expect(updated.item_subtotal).toBe(8_000);
});

test("cart line pricing falls back to the base price without matching context", async () => {
  const { db, storeId, variantId } = await seedPricedVariant();

  const cart = await createCartForStore(db, storeId, [], {
    currency_code: "usd",
  });
  const updated = await addLineItemToCart(db, storeId, cart.id, {
    variant_id: variantId,
    quantity: 2,
  });

  expect(updated.items).toHaveLength(1);
  expect(updated.items[0].unit_price).toBe(5_000);
  expect(updated.item_subtotal).toBe(10_000);
});

test("customer group price rules apply and reprice an existing line", async () => {
  const { db, storeId, variantId, regionId } = await seedPricedVariant();
  const { customerId } = await seedCustomerGroupPricing(db, storeId);

  const cart = await createCartForStore(db, storeId, [], {
    region_id: regionId,
    currency_code: "usd",
  });
  const added = await addLineItemToCart(db, storeId, cart.id, {
    variant_id: variantId,
    quantity: 1,
  });
  expect(added.items[0].unit_price).toBe(4_000);

  const withCustomer = await setCartCustomer(db, storeId, cart.id, {
    customer_id: customerId,
  });
  expect(withCustomer.items[0].unit_price).toBe(3_000);
  expect(withCustomer.item_subtotal).toBe(3_000);
});
