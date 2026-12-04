import { beforeEach, describe, expect, test } from "vitest";

import {
  CommerceError,
  addCartShippingMethod,
  addLineItemToCart,
  applyCartAdjustments,
  completeCartForStore,
  createCartForStore,
  getCartForStore,
  order,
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

async function openCart(quantity = 1) {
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
  await addCartShippingMethod(db, storeId, cart.id, {
    name: "Standard",
    amount: 0,
    isTaxInclusive: false,
  });
  const added = await addLineItemToCart(db, storeId, cart.id, {
    variantId: variantId,
    quantity,
  });
  return { cart: added, lineId: added.items[0].id };
}

describe("host cart adjustment validation", () => {
  test("applies line and order discounts and recomputes every total", async () => {
    const { cart, lineId } = await openCart(2);
    expect(cart.item_subtotal).toBe(8_000);
    expect(cart.total).toBe(8_000);

    const adjusted = applyCartAdjustments(cart, [
      {
        kind: "line_discount",
        targetId: lineId,
        code: "LINE10",
        amount: { currency: "usd", minorUnits: 800 },
      },
      {
        kind: "order_discount",
        code: "ORDER5",
        amount: { currency: "usd", minorUnits: 500 },
      },
    ]);

    expect(adjusted.total).toBe(6_700);
    expect(adjusted.subtotal).toBe(8_000);
    expect(adjusted.discount_total).toBe(1_300);
    expect(adjusted.item_total).toBe(6_700);
    expect(adjusted.items[0].adjustments).toHaveLength(2);
    expect(adjusted.items[0].adjustments.map((entry) => entry.code)).toEqual([
      "LINE10",
      "ORDER5",
    ]);
    expect(
      adjusted.items[0].adjustments.every(
        (entry) => entry.provider_id === "plugin"
      )
    ).toBe(true);
  });

  test("rejects wrong currency, unknown targets and over-discounting", async () => {
    const { cart, lineId } = await openCart(1);

    expect(() =>
      applyCartAdjustments(cart, [
        {
          kind: "line_discount",
          targetId: lineId,
          amount: { currency: "eur", minorUnits: 100 },
        },
      ])
    ).toThrow(CommerceError);

    expect(() =>
      applyCartAdjustments(cart, [
        {
          kind: "line_discount",
          targetId: "cart_line_missing",
          amount: { currency: "usd", minorUnits: 100 },
        },
      ])
    ).toThrow(CommerceError);

    expect(() =>
      applyCartAdjustments(cart, [
        {
          kind: "line_discount",
          targetId: lineId,
          amount: { currency: "usd", minorUnits: 4_001 },
        },
      ])
    ).toThrow(CommerceError);

    expect(() =>
      applyCartAdjustments(cart, [
        {
          kind: "order_discount",
          targetId: lineId,
          amount: { currency: "usd", minorUnits: 100 },
        },
      ])
    ).toThrow(CommerceError);
  });

  test("order discounts never exceed the remaining line base", async () => {
    const { cart } = await openCart(1);
    expect(() =>
      applyCartAdjustments(cart, [
        {
          kind: "order_discount",
          amount: { currency: "usd", minorUnits: cart.subtotal + 1 },
        },
      ])
    ).toThrow(CommerceError);

    // Discounts are cumulative across plugins, not validated in isolation.
    expect(() =>
      applyCartAdjustments(cart, [
        {
          kind: "order_discount",
          code: "PLUGIN_A",
          amount: { currency: "usd", minorUnits: 3_000 },
        },
        {
          kind: "order_discount",
          code: "PLUGIN_B",
          amount: { currency: "usd", minorUnits: 1_001 },
        },
      ])
    ).toThrow(CommerceError);
  });
});

describe("checkout plugin hooks", () => {
  test("prices the order from the host-validated overlay", async () => {
    const { cart } = await openCart(1);

    const completed = await completeCartForStore(
      db,
      storeId,
      cart.id,
      {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
        prepareCart: async (current) =>
          applyCartAdjustments(current, [
            {
              kind: "order_discount",
              code: "FULL100",
              amount: {
                currency: current.currency_code,
                minorUnits: current.total,
              },
            },
          ]),
      }
    );

    expect(completed.total).toBe(0);
    expect(completed.discount_total).toBe(cart.total);
    expect(completed.items).toHaveLength(1);
    expect(
      completed.items[0].adjustments.some(
        (entry) => entry.code === "FULL100"
      )
    ).toBe(true);
  });

  test("a failing checkout policy leaves no order behind", async () => {
    const { cart } = await openCart(1);

    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
        validateCheckout: async () => {
          throw new CommerceError(
            "conflict",
            "blocked by policy",
            "plugin_checkout_blocked"
          );
        },
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "plugin_checkout_blocked",
    });

    expect(await db.select().from(order)).toHaveLength(0);
    const stillOpen = await getCartForStore(db, storeId, cart.id);
    expect(stillOpen.completed_at).toBeNull();
  });
});
