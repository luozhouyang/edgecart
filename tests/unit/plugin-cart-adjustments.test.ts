import { describe, expect, test } from "vitest";

import { applyCartAdjustments } from "../../packages/commerce-cart/src/index.ts";
import type { HostCartAdjustment } from "@edgecart/contract";
import type { CartAdjustmentDTO, CartDTO, CartLineItemDTO, CartShippingMethodDTO } from "@edgecart/contract";

function adjustment(
  amount: number,
  code = "PROMO"
): CartAdjustmentDTO {
  return {
    id: `adj_${code}`,
    code,
    promotionId: null,
    amount,
    isTaxInclusive: false,
    description: null,
    providerId: null,
  };
}

function line(overrides: Partial<CartLineItemDTO> = {}): CartLineItemDTO {
  return {
    id: "line_1",
    cartId: "cart_1",
    title: "Test line",
    subtitle: null,
    thumbnail: null,
    quantity: 2,
    variantId: "var_1",
    productId: "prod_1",
    productTitle: "Test",
    productDescription: null,
    productSubtitle: null,
    productType: null,
    productTypeId: null,
    productCollection: null,
    productHandle: "test",
    variantSku: null,
    variantBarcode: null,
    variantTitle: null,
    variantOptionValues: [],
    requiresShipping: false,
    isDiscountable: true,
    isGiftcard: false,
    isTaxInclusive: false,
    isCustomPrice: false,
    compareAtUnitPrice: null,
    unitPrice: 1_000,
    subtotal: 2_000,
    discountTotal: 0,
    taxTotal: 200,
    total: 2_200,
    originalSubtotal: 2_000,
    originalTotal: 2_200,
    originalTaxTotal: 200,
    adjustments: [],
    taxLines: [
      {
        id: "tax_1",
        description: null,
        code: "VAT",
        rate: 10,
        providerId: null,
        taxRateId: null,
      },
    ],
    metadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function method(
  overrides: Partial<CartShippingMethodDTO> = {}
): CartShippingMethodDTO {
  return {
    id: "sm_1",
    cartId: "cart_1",
    name: "Standard",
    description: null,
    amount: 500,
    isTaxInclusive: false,
    shippingOptionId: null,
    data: {},
    subtotal: 500,
    discountTotal: 0,
    taxTotal: 0,
    total: 500,
    originalSubtotal: 500,
    originalTotal: 500,
    originalTaxTotal: 0,
    adjustments: [],
    taxLines: [],
    metadata: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function cart(overrides: Partial<CartDTO> = {}): CartDTO {
  const items = overrides.items ?? [line()];
  const methods = overrides.shippingMethods ?? [method()];
  return {
    id: "cart_1",
    regionId: null,
    customerId: null,
    salesChannelId: null,
    email: null,
    currencyCode: "usd",
    locale: null,
    completedAt: null,
    shippingAddressId: null,
    billingAddressId: null,
    shippingAddress: null,
    billingAddress: null,
    items,
    shippingMethods: methods,
    promotions: [],
    giftCards: [],
    metadata: {},
    itemTotal: 2_000,
    itemSubtotal: 2_000,
    itemTaxTotal: 200,
    originalItemTotal: 2_000,
    originalItemSubtotal: 2_000,
    originalItemTaxTotal: 200,
    shippingTotal: 500,
    shippingSubtotal: 500,
    shippingTaxTotal: 0,
    originalShippingTotal: 500,
    originalShippingSubtotal: 500,
    originalShippingTaxTotal: 0,
    discountTotal: 0,
    discountTaxTotal: 0,
    giftCardTotal: 0,
    giftCardTaxTotal: 0,
    total: 2_500,
    subtotal: 2_500,
    taxTotal: 200,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const LINE_DISCOUNT: HostCartAdjustment = {
  kind: "line_discount",
  targetId: "line_1",
  code: "PLUGIN10",
  amount: { currency: "usd", minorUnits: 1_000 },
};

describe("host cart adjustments", () => {
  test("recomputes line tax and aggregate totals from the discounted base", () => {
    const adjusted = applyCartAdjustments(cart(), [LINE_DISCOUNT]);
    expect(adjusted.items[0].subtotal).toBe(2_000);
    expect(adjusted.items[0].discountTotal).toBe(1_000);
    expect(adjusted.items[0].taxTotal).toBe(100);
    expect(adjusted.items[0].total).toBe(1_100);
    expect(adjusted.discountTotal).toBe(1_000);
    expect(adjusted.total).toBe(1_600);
    expect(adjusted.taxTotal).toBe(100);
  });

  test("accounts for promotion discounts before the plugin discount", () => {
    const existing = line({ adjustments: [adjustment(500)] });
    const adjusted = applyCartAdjustments(cart({ items: [existing] }), [
      LINE_DISCOUNT,
    ]);
    expect(adjusted.items[0].adjustments).toHaveLength(2);
    expect(adjusted.items[0].discountTotal).toBe(1_500);
    expect(adjusted.items[0].total).toBe(550);
  });

  test("applies shipping discounts and keeps totals consistent", () => {
    const adjusted = applyCartAdjustments(cart(), [
      {
        kind: "shipping_discount",
        targetId: "sm_1",
        amount: { currency: "usd", minorUnits: 500 },
      },
    ]);
    expect(adjusted.shippingMethods[0].discountTotal).toBe(500);
    expect(adjusted.shippingMethods[0].total).toBe(0);
    expect(adjusted.shippingTotal).toBe(0);
    expect(adjusted.total).toBe(2_200);
  });

  test("distributes an order discount across lines exactly", () => {
    const first = line({ id: "line_1", unitPrice: 1_000, subtotal: 2_000 });
    const second = line({
      id: "line_2",
      unitPrice: 1_000,
      subtotal: 1_000,
      quantity: 1,
      taxTotal: 100,
      total: 1_100,
      originalTotal: 1_100,
      originalTaxTotal: 100,
    });
    const adjusted = applyCartAdjustments(
      cart({ items: [first, second], shippingMethods: [] }),
      [
        {
          kind: "order_discount",
          code: "ORDER",
          amount: { currency: "usd", minorUnits: 1_000 },
        },
      ]
    );
    expect(adjusted.discountTotal).toBe(1_000);
    expect(
      adjusted.items.reduce((sum, item) => sum + item.discountTotal, 0)
    ).toBe(1_000);
    expect(adjusted.total).toBe(2_200);
  });

  test("does not let non-discountable lines receive order discounts", () => {
    const locked = line({ id: "line_locked", isDiscountable: false });
    expect(() =>
      applyCartAdjustments(cart({ items: [locked], shippingMethods: [] }), [
        {
          kind: "order_discount",
          amount: { currency: "usd", minorUnits: 100 },
        },
      ])
    ).toThrow();
  });
});
