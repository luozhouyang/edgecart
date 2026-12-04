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
    promotion_id: null,
    amount,
    is_tax_inclusive: false,
    description: null,
    provider_id: null,
  };
}

function line(overrides: Partial<CartLineItemDTO> = {}): CartLineItemDTO {
  return {
    id: "line_1",
    cart_id: "cart_1",
    title: "Test line",
    subtitle: null,
    thumbnail: null,
    quantity: 2,
    variant_id: "var_1",
    product_id: "prod_1",
    product_title: "Test",
    product_description: null,
    product_subtitle: null,
    product_type: null,
    product_type_id: null,
    product_collection: null,
    product_handle: "test",
    variant_sku: null,
    variant_barcode: null,
    variant_title: null,
    variant_option_values: [],
    requires_shipping: false,
    is_discountable: true,
    is_giftcard: false,
    is_tax_inclusive: false,
    is_custom_price: false,
    compare_at_unit_price: null,
    unit_price: 1_000,
    subtotal: 2_000,
    discount_total: 0,
    tax_total: 200,
    total: 2_200,
    original_subtotal: 2_000,
    original_total: 2_200,
    original_tax_total: 200,
    adjustments: [],
    tax_lines: [
      {
        id: "tax_1",
        description: null,
        code: "VAT",
        rate: 10,
        provider_id: null,
        tax_rate_id: null,
      },
    ],
    metadata: {},
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function method(
  overrides: Partial<CartShippingMethodDTO> = {}
): CartShippingMethodDTO {
  return {
    id: "sm_1",
    cart_id: "cart_1",
    name: "Standard",
    description: null,
    amount: 500,
    is_tax_inclusive: false,
    shipping_option_id: null,
    data: {},
    subtotal: 500,
    discount_total: 0,
    tax_total: 0,
    total: 500,
    original_subtotal: 500,
    original_total: 500,
    original_tax_total: 0,
    adjustments: [],
    tax_lines: [],
    metadata: {},
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function cart(overrides: Partial<CartDTO> = {}): CartDTO {
  const items = overrides.items ?? [line()];
  const methods = overrides.shipping_methods ?? [method()];
  return {
    id: "cart_1",
    region_id: null,
    customer_id: null,
    sales_channel_id: null,
    email: null,
    currency_code: "usd",
    locale: null,
    completed_at: null,
    shipping_address_id: null,
    billing_address_id: null,
    shipping_address: null,
    billing_address: null,
    items,
    shipping_methods: methods,
    promotions: [],
    metadata: {},
    item_total: 2_000,
    item_subtotal: 2_000,
    item_tax_total: 200,
    original_item_total: 2_000,
    original_item_subtotal: 2_000,
    original_item_tax_total: 200,
    shipping_total: 500,
    shipping_subtotal: 500,
    shipping_tax_total: 0,
    original_shipping_total: 500,
    original_shipping_subtotal: 500,
    original_shipping_tax_total: 0,
    discount_total: 0,
    discount_tax_total: 0,
    gift_card_total: 0,
    gift_card_tax_total: 0,
    total: 2_500,
    subtotal: 2_500,
    tax_total: 200,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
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
    expect(adjusted.items[0].discount_total).toBe(1_000);
    expect(adjusted.items[0].tax_total).toBe(100);
    expect(adjusted.items[0].total).toBe(1_100);
    expect(adjusted.discount_total).toBe(1_000);
    expect(adjusted.total).toBe(1_600);
    expect(adjusted.tax_total).toBe(100);
  });

  test("accounts for promotion discounts before the plugin discount", () => {
    const existing = line({ adjustments: [adjustment(500)] });
    const adjusted = applyCartAdjustments(cart({ items: [existing] }), [
      LINE_DISCOUNT,
    ]);
    expect(adjusted.items[0].adjustments).toHaveLength(2);
    expect(adjusted.items[0].discount_total).toBe(1_500);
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
    expect(adjusted.shipping_methods[0].discount_total).toBe(500);
    expect(adjusted.shipping_methods[0].total).toBe(0);
    expect(adjusted.shipping_total).toBe(0);
    expect(adjusted.total).toBe(2_200);
  });

  test("distributes an order discount across lines exactly", () => {
    const first = line({ id: "line_1", unit_price: 1_000, subtotal: 2_000 });
    const second = line({
      id: "line_2",
      unit_price: 1_000,
      subtotal: 1_000,
      quantity: 1,
      tax_total: 100,
      total: 1_100,
      original_total: 1_100,
      original_tax_total: 100,
    });
    const adjusted = applyCartAdjustments(
      cart({ items: [first, second], shipping_methods: [] }),
      [
        {
          kind: "order_discount",
          code: "ORDER",
          amount: { currency: "usd", minorUnits: 1_000 },
        },
      ]
    );
    expect(adjusted.discount_total).toBe(1_000);
    expect(
      adjusted.items.reduce((sum, item) => sum + item.discount_total, 0)
    ).toBe(1_000);
    expect(adjusted.total).toBe(2_200);
  });

  test("does not let non-discountable lines receive order discounts", () => {
    const locked = line({ id: "line_locked", is_discountable: false });
    expect(() =>
      applyCartAdjustments(cart({ items: [locked], shipping_methods: [] }), [
        {
          kind: "order_discount",
          amount: { currency: "usd", minorUnits: 100 },
        },
      ])
    ).toThrow();
  });
});
