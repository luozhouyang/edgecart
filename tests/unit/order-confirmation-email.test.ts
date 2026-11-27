import { expect, test } from "vitest";

import { renderOrderConfirmationEmail } from "../../apps/edgecart/src/lib/emails/order-confirmation";
import type { OrderDTO } from "../../packages/commerce/src/index.ts";

function buildOrder(overrides: Partial<OrderDTO> = {}): OrderDTO {
  return {
    id: "order_1",
    display_id: 1001,
    currency_code: "usd",
    payment_status: "authorized",
    item_subtotal: 5000,
    discount_total: 0,
    shipping_total: 500,
    tax_total: 400,
    total: 5900,
    shipping_address: {
      id: "addr_1",
      customer_id: null,
      company: null,
      first_name: "Ada",
      last_name: "Lovelace",
      address_1: "1 Analytical Way",
      address_2: null,
      city: "London",
      country_code: "GB",
      province: null,
      postal_code: "N1",
      phone: null,
      metadata: {},
    },
    items: [
      {
        id: "item_1",
        title: "Widget <b>\"pro\"</b> & co",
        variant_title: "Large",
        quantity: 2,
        unit_price: 2500,
        total: 5000,
      },
    ],
    ...overrides,
  } as unknown as OrderDTO;
}

test("renders subject, items, totals and escaping", () => {
  const email = renderOrderConfirmationEmail({
    storeName: "Test store",
    orderNumber: "1001",
    orderUrl: "https://shop.example.com/store/order/order_1#token=abc",
    order: buildOrder(),
  });

  expect(email.subject).toBe("Order #1001 confirmed — Test store");

  // User-controlled values are escaped in HTML.
  expect(email.html).toContain(
    "Widget &lt;b&gt;&quot;pro&quot;&lt;/b&gt; &amp; co"
  );
  expect(email.html).not.toContain("<b>\"pro\"</b>");
  expect(email.html).toContain("1 Analytical Way");
  expect(email.html).toContain("https://shop.example.com/store/order/order_1#token=abc");

  expect(email.text).toContain("Order #1001 confirmed");
  expect(email.text).toContain(
    "- Widget <b>\"pro\"</b> & co (Large): 2 x 25.00 USD = 50.00 USD"
  );
  expect(email.text).toContain("Subtotal: 50.00 USD");
  expect(email.text).toContain("Shipping: 5.00 USD");
  expect(email.text).toContain("Tax: 4.00 USD");
  expect(email.text).toContain("Total: 59.00 USD");
  expect(email.text).toContain("View your order:");
});

test("uses the currency exponent from the shared commerce table", () => {
  const jpy = renderOrderConfirmationEmail({
    storeName: "Store",
    orderNumber: "1",
    orderUrl: null,
    order: buildOrder({
      currency_code: "jpy",
      item_subtotal: 1000,
      shipping_total: 0,
      tax_total: 0,
      total: 1000,
      items: [
        {
          id: "item_1",
          title: "Manga",
          variant_title: null,
          quantity: 1,
          unit_price: 1000,
          total: 1000,
        },
      ],
    } as Partial<OrderDTO>),
  });
  expect(jpy.text).toContain("Total: 1,000 JPY");
  expect(jpy.text).not.toContain("1,000.00 JPY");

  const kwd = renderOrderConfirmationEmail({
    storeName: "Store",
    orderNumber: "2",
    orderUrl: null,
    order: buildOrder({
      currency_code: "kwd",
      item_subtotal: 1234,
      shipping_total: 0,
      tax_total: 0,
      total: 1234,
      items: [],
    } as Partial<OrderDTO>),
  });
  expect(kwd.text).toContain("Total: 1.234 KWD");
});

test("omits the link and zero-value lines when not applicable", () => {
  const email = renderOrderConfirmationEmail({
    storeName: "Store",
    orderNumber: "3",
    orderUrl: null,
    order: buildOrder({ shipping_address: null }),
  });

  expect(email.html).not.toContain("View your order");
  expect(email.text).not.toContain("View your order");
  expect(email.html).not.toContain("Shipping address");
  expect(email.text).not.toContain("Discount");
});

test("shows a discount row when the order has one", () => {
  const email = renderOrderConfirmationEmail({
    storeName: "Store",
    orderNumber: "4",
    orderUrl: null,
    order: buildOrder({ discount_total: 500, total: 5400 }),
  });
  expect(email.text).toContain("Discount: -5.00 USD");
});

test("describes manual-capture payment state", () => {
  const email = renderOrderConfirmationEmail({
    storeName: "Store",
    orderNumber: "5",
    orderUrl: null,
    order: buildOrder(),
  });
  expect(email.text).toContain(
    "Payment authorized — you are charged when your order ships"
  );
});
