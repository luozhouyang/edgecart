import { expect, test } from "vitest";

import { renderOrderConfirmationEmail } from "../../apps/edgecart/src/lib/emails/order-confirmation";
import type { GiftCardDTO, OrderDTO } from "@edgecart/contract";

function buildOrder(overrides: Partial<OrderDTO> = {}): OrderDTO {
  return {
    id: "order_1",
    displayId: 1001,
    currencyCode: "usd",
    paymentStatus: "authorized",
    itemSubtotal: 5000,
    discountTotal: 0,
    shippingTotal: 500,
    taxTotal: 400,
    total: 5900,
    shippingAddress: {
      id: "addr_1",
      customerId: null,
      company: null,
      firstName: "Ada",
      lastName: "Lovelace",
      address1: "1 Analytical Way",
      address2: null,
      city: "London",
      countryCode: "GB",
      province: null,
      postalCode: "N1",
      phone: null,
      metadata: {},
    },
    items: [
      {
        id: "item_1",
        title: "Widget <b>\"pro\"</b> & co",
        variantTitle: "Large",
        quantity: 2,
        unitPrice: 2500,
        total: 5000,
      },
    ],
    ...overrides,
  } as OrderDTO;
}

test("renders subject, items, totals and escaping", () => {
  const email = renderOrderConfirmationEmail({
    storeName: "Test store",
    orderNumber: "1001",
    orderUrl: "https://shop.example.com/order/order_1#token=abc",
    order: buildOrder(),
  });

  expect(email.subject).toBe("Order #1001 confirmed — Test store");

  // User-controlled values are escaped in HTML.
  expect(email.html).toContain(
    "Widget &lt;b&gt;&quot;pro&quot;&lt;/b&gt; &amp; co"
  );
  expect(email.html).not.toContain("<b>\"pro\"</b>");
  expect(email.html).toContain("1 Analytical Way");
  expect(email.html).toContain("https://shop.example.com/order/order_1#token=abc");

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
      currencyCode: "jpy",
      itemSubtotal: 1000,
      shippingTotal: 0,
      taxTotal: 0,
      total: 1000,
      items: [
        {
          id: "item_1",
          title: "Manga",
          variantTitle: null,
          quantity: 1,
          unitPrice: 1000,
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
      currencyCode: "kwd",
      itemSubtotal: 1234,
      shippingTotal: 0,
      taxTotal: 0,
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
    order: buildOrder({ shippingAddress: null }),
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
    order: buildOrder({ discountTotal: 500, total: 5400 }),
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

test("lists active gift cards without codes and links only when a URL exists", () => {
  const card = (overrides: Partial<GiftCardDTO>): GiftCardDTO =>
    ({
      id: "gc_1",
      codeLast4: "AB12",
      currencyCode: "usd",
      initialAmount: 2500,
      balance: 2500,
      status: "active",
      expiresAt: null,
      customerId: null,
      orderId: "order_1",
      revealAvailable: true,
      metadata: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...overrides,
    }) as GiftCardDTO;

  const withUrl = renderOrderConfirmationEmail({
    storeName: "Store",
    orderNumber: "6",
    orderUrl: "https://shop.example.com/order/order_1",
    order: buildOrder(),
    giftCards: [
      card({}),
      card({ id: "gc_2", codeLast4: "ZZ99", status: "disabled" }),
    ],
  });

  expect(withUrl.html).toContain("Gift cards");
  expect(withUrl.html).toContain("25.00 USD");
  expect(withUrl.html).toContain("ending in AB12");
  expect(withUrl.html).not.toContain("ending in ZZ99");
  expect(withUrl.text).toContain("Gift cards:");
  expect(withUrl.text).toContain("25.00 USD ending in AB12");
  expect(withUrl.text).not.toContain("ZZ99");
  expect(withUrl.html).toContain("View your order to see the full card codes");

  const withoutUrl = renderOrderConfirmationEmail({
    storeName: "Store",
    orderNumber: "7",
    orderUrl: null,
    order: buildOrder(),
    giftCards: [card({})],
  });
  expect(withoutUrl.html).not.toContain(
    "View your order to see the full card codes"
  );
  expect(withoutUrl.text).not.toContain(
    "View your order to see the full card codes"
  );
});
