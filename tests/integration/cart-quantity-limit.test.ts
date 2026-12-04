import { beforeEach, expect, test } from "vitest";

import {
  MAX_CART_LINE_QUANTITY,
  addLineItemToCart,
  createCartForStore,
  updateCartLineItem,
} from "../../packages/commerce/src/index.ts";
import { updateLineItemSchema } from "../../packages/api-schemas/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

beforeEach(async () => {
  await resetDatabase();
});

test("cart line quantity is capped at the maximum", async () => {
  const { db, storeId, variantId } = await seedPricedVariant();
  const cart = await createCartForStore(db, storeId, [], {
    currencyCode: "usd",
  });

  await expect(
    addLineItemToCart(db, storeId, cart.id, {
      variantId: variantId,
      quantity: MAX_CART_LINE_QUANTITY + 1,
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  const full = await addLineItemToCart(db, storeId, cart.id, {
    variantId: variantId,
    quantity: MAX_CART_LINE_QUANTITY,
  });
  expect(full.items[0].quantity).toBe(MAX_CART_LINE_QUANTITY);

  // Adding to an existing line must respect the same cap even though the
  // incoming quantity alone is valid.
  await expect(
    addLineItemToCart(db, storeId, cart.id, {
      variantId: variantId,
      quantity: 1,
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  // Updating a line goes through the request schema, which enforces the cap.
  expect(() =>
    updateLineItemSchema.parse({ quantity: MAX_CART_LINE_QUANTITY + 1 })
  ).toThrow();

  // The existing minimum validation is unchanged.
  expect(() => updateLineItemSchema.parse({ quantity: 0 })).toThrow();

  const unchanged = await updateCartLineItem(
    db,
    storeId,
    cart.id,
    full.items[0].id,
    updateLineItemSchema.parse({ quantity: MAX_CART_LINE_QUANTITY })
  );
  expect(unchanged.items[0].quantity).toBe(MAX_CART_LINE_QUANTITY);
});
