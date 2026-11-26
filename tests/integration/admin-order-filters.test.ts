import { beforeEach, describe, expect, test } from "vitest";

import {
  buildFilterConditions,
  cart,
  listOrdersForStore,
  order as orderTable,
  parseListParams,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

beforeEach(async () => {
  await resetDatabase();
});

const listParams = parseListParams({}, { defaultLimit: 20 });

/**
 * `GET /api/orders` builds these conditions from the query string; the route
 * is a thin wrapper, so exercising the same builder + service here pins the
 * filter semantics without an HTTP harness.
 */
function orderFilters(query: string) {
  return {
    extra: buildFilterConditions(
      new URLSearchParams(query),
      {
        payment_status: { column: orderTable.paymentStatus },
        fulfillment_status: { column: orderTable.fulfillmentStatus },
      },
      new Set(["limit", "offset", "order", "q", "fields"])
    ),
  };
}

describe("listOrdersForStore status filters", () => {
  test("filters by payment_status and fulfillment_status", async () => {
    const { db, storeId } = await seedPricedVariant();
    // One order per cart is enforced by the checkout path; give each order
    // its own cart so the fixtures reflect real data.
    await db.insert(cart).values([
      { id: "cart_auth", storeId, currencyCode: "usd" },
      { id: "cart_cap", storeId, currencyCode: "usd" },
    ] as never);
    await db.insert(orderTable).values([
      {
        id: "ord_authorized",
        storeId,
        cartId: "cart_auth",
        displayId: 1,
        currencyCode: "usd",
        paymentStatus: "authorized",
        fulfillmentStatus: "not_fulfilled",
      },
      {
        id: "ord_captured",
        storeId,
        cartId: "cart_cap",
        displayId: 2,
        currencyCode: "usd",
        paymentStatus: "captured",
        fulfillmentStatus: "fulfilled",
      },
    ] as never);

    const byPayment = await listOrdersForStore(
      db,
      storeId,
      listParams,
      orderFilters("payment_status=authorized")
    );
    expect(byPayment.orders.map((row) => row.id)).toEqual(["ord_authorized"]);
    expect(byPayment.count).toBe(1);

    const byFulfillment = await listOrdersForStore(
      db,
      storeId,
      listParams,
      orderFilters("fulfillment_status=fulfilled")
    );
    expect(byFulfillment.orders.map((row) => row.id)).toEqual(["ord_captured"]);
    expect(byFulfillment.count).toBe(1);

    const combined = await listOrdersForStore(
      db,
      storeId,
      listParams,
      orderFilters("payment_status=captured&fulfillment_status=fulfilled")
    );
    expect(combined.orders.map((row) => row.id)).toEqual(["ord_captured"]);
  });

  test("an unknown status matches nothing instead of being ignored", async () => {
    const { db, storeId } = await seedPricedVariant();
    await db.insert(cart).values({
      id: "cart_any",
      storeId,
      currencyCode: "usd",
    } as never);
    await db.insert(orderTable).values({
      id: "ord_any",
      storeId,
      cartId: "cart_any",
      displayId: 1,
      currencyCode: "usd",
    } as never);

    const result = await listOrdersForStore(
      db,
      storeId,
      listParams,
      orderFilters("payment_status=refunded")
    );
    expect(result.orders).toEqual([]);
    expect(result.count).toBe(0);
  });
});
