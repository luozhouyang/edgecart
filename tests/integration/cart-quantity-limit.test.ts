import { beforeEach, expect, test } from "vitest";

import {
  MAX_CART_LINE_QUANTITY,
  addLineItemToCart,
  createCartForStore,
  updateCartLineItem,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

beforeEach(async () => {
  await resetDatabase();
});

test("cart line quantity is capped at the maximum", async () => {
  const { db, storeId, variantId } = await seedPricedVariant();
  const cart = await createCartForStore(db, storeId, [], {
    currency_code: "usd",
  });

  await expect(
    addLineItemToCart(db, storeId, cart.id, {
      variant_id: variantId,
      quantity: MAX_CART_LINE_QUANTITY + 1,
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const full = await addLineItemToCart(db, storeId, cart.id, {
    variant_id: variantId,
    quantity: MAX_CART_LINE_QUANTITY,
  });
  expect(full.items[0].quantity).toBe(MAX_CART_LINE_QUANTITY);

  // Adding to an existing line must respect the same cap even though the
  // incoming quantity alone is valid.
  await expect(
    addLineItemToCart(db, storeId, cart.id, {
      variant_id: variantId,
      quantity: 1,
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  await expect(
    updateCartLineItem(
      db,
      storeId,
      cart.id,
      full.items[0].id,
      { quantity: MAX_CART_LINE_QUANTITY + 1 }
    )
  ).rejects.toMatchObject({ type: "invalid_data" });

  // The existing minimum validation is unchanged.
  await expect(
    updateCartLineItem(db, storeId, cart.id, full.items[0].id, {
      quantity: 0,
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const unchanged = await updateCartLineItem(
    db,
    storeId,
    cart.id,
    full.items[0].id,
    { quantity: MAX_CART_LINE_QUANTITY }
  );
  expect(unchanged.items[0].quantity).toBe(MAX_CART_LINE_QUANTITY);
});
