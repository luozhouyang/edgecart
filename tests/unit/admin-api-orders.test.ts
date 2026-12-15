import { describe, expect, test } from "vitest";

import { createAdminApi } from "../../packages/admin-api/src/index.ts";
import type { AdminApi } from "@edgecart/contract";

interface FetchCall {
  input: RequestInfo | URL;
  init?: RequestInit;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fakeFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>
): { fetch: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ input, init });
    return await handler(String(input), init);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

function headersOf(init?: RequestInit): Record<string, string> {
  return Object.fromEntries(new Headers(init?.headers).entries());
}

const draft = { order: { id: "ord_1" }, cart: { id: "cart_1" } };
const edit = {
  change: { id: "oc_1", version: 1 },
  cart: { id: "cart_1" },
  actions: [],
};

describe("admin orders draft and edit client", () => {
  test("builds draft, edit and manual-payment paths and payloads", async () => {
    const fake = fakeFetch((url) => {
      if (url.includes("/orders/drafts?")) {
        return jsonResponse({ orders: [], count: 0, offset: 0, limit: 10 });
      }
      if (url.endsWith("/orders/drafts/d_1/convert")) {
        return jsonResponse({ order: { id: "ord_1" } });
      }
      if (
        url.endsWith("/orders/drafts/d_1/items") ||
        url.endsWith("/orders/drafts/d_1")
      ) {
        return jsonResponse(draft);
      }
      if (url.endsWith("/orders/drafts")) {
        return jsonResponse(draft);
      }
      if (url.endsWith("/orders/ord_1/edits/current")) {
        return jsonResponse({ orderEdit: edit });
      }
      if (url.endsWith("/orders/ord_1/edits")) {
        return jsonResponse({ orderEdit: edit });
      }
      if (url.endsWith("/order-edits/oc_1/actions")) {
        return jsonResponse({ orderEdit: edit });
      }
      if (url.endsWith("/order-edits/oc_1/cancel")) {
        return jsonResponse({
          orderChange: { id: "oc_1", status: "canceled" },
        });
      }
      if (url.endsWith("/order-edits/oc_1/confirm")) {
        return jsonResponse({ order: { id: "ord_1", version: 2 } });
      }
      if (url.endsWith("/orders/ord_1/payments/manual")) {
        return jsonResponse({
          payment: { id: "pay_1" },
          capture: { id: "cap_1" },
        });
      }
      return jsonResponse({});
    });

    // The contract's `AdminApi["orders"]` must be assignable without a cast.
    const api: AdminApi = createAdminApi({
      storeId: "store_1",
      apiBaseUrl: "https://shop.test/api",
      fetch: fake.fetch,
    });
    const orders = api.orders;

    await orders.drafts.create({
      email: "buyer@example.com",
      currencyCode: "usd",
    });
    await orders.drafts.list({ limit: 10, offset: 0 });
    await orders.drafts.get("d_1");
    await orders.drafts.update("d_1", {
      email: "next@example.com",
      shippingAddress: { city: "Test" },
    });
    await orders.drafts.addItem("d_1", { variantId: "var_1", quantity: 2 });
    await orders.drafts.convert("d_1", {
      payment: "manual",
      idempotencyKey: "conv_1",
      expectedCartUpdatedAt: "2026-12-14T12:00:00.000Z",
    });
    const createdEdit = await orders.edits.create("ord_1");
    expect(createdEdit.change.id).toBe("oc_1");
    expect(createdEdit.cart.id).toBe("cart_1");
    const currentEdit = await orders.edits.getCurrent("ord_1");
    expect(currentEdit.change.id).toBe("oc_1");
    const stagedEdit = await orders.edits.addAction("oc_1", {
      action: "set_quantity",
      itemId: "item_1",
      quantity: 3,
    });
    expect(stagedEdit.actions).toEqual([]);
    const canceledChange = await orders.edits.cancel("oc_1");
    expect(canceledChange.status).toBe("canceled");
    const confirmedOrder = await orders.edits.confirm(
      "oc_1",
      { expectedVersion: 1 },
      { idempotencyKey: "confirm_1" }
    );
    expect(confirmedOrder.version).toBe(2);
    const manual = await orders.recordManualPayment(
      "ord_1",
      { amount: 500 },
      { idempotencyKey: "idem_1" }
    );
    expect(manual.payment.id).toBe("pay_1");
    expect(manual.capture.id).toBe("cap_1");

    expect(fake.calls.map((call) => String(call.input))).toEqual([
      "https://shop.test/api/orders/drafts",
      "https://shop.test/api/orders/drafts?limit=10&offset=0",
      "https://shop.test/api/orders/drafts/d_1",
      "https://shop.test/api/orders/drafts/d_1",
      "https://shop.test/api/orders/drafts/d_1/items",
      "https://shop.test/api/orders/drafts/d_1/convert",
      "https://shop.test/api/orders/ord_1/edits",
      "https://shop.test/api/orders/ord_1/edits/current",
      "https://shop.test/api/order-edits/oc_1/actions",
      "https://shop.test/api/order-edits/oc_1/cancel",
      "https://shop.test/api/order-edits/oc_1/confirm",
      "https://shop.test/api/orders/ord_1/payments/manual",
    ]);

    expect(fake.calls[0].init?.method).toBe("POST");
    expect(fake.calls[0].init?.body).toBe(
      JSON.stringify({
        email: "buyer@example.com",
        currencyCode: "usd",
      })
    );
    expect(fake.calls[1].init?.method).toBe("GET");
    expect(fake.calls[3].init?.method).toBe("POST");
    expect(fake.calls[3].init?.body).toBe(
      JSON.stringify({
        email: "next@example.com",
        shippingAddress: { city: "Test" },
      })
    );
    expect(fake.calls[4].init?.body).toBe(
      JSON.stringify({ variantId: "var_1", quantity: 2 })
    );
    expect(fake.calls[5].init?.body).toBe(
      JSON.stringify({
        payment: "manual",
        idempotencyKey: "conv_1",
        expectedCartUpdatedAt: "2026-12-14T12:00:00.000Z",
      })
    );
    expect(fake.calls[6].init?.method).toBe("POST");
    expect(fake.calls[8].init?.body).toBe(
      JSON.stringify({
        action: "set_quantity",
        itemId: "item_1",
        quantity: 3,
      })
    );
    expect(fake.calls[10].init?.body).toBe(
      JSON.stringify({ expectedVersion: 1 })
    );
    expect(headersOf(fake.calls[10].init)["idempotency-key"]).toBe(
      "confirm_1"
    );
    expect(fake.calls[11].init?.body).toBe(JSON.stringify({ amount: 500 }));
    expect(headersOf(fake.calls[11].init)["idempotency-key"]).toBe("idem_1");
    expect(headersOf(fake.calls[11].init)["x-store-id"]).toBe("store_1");
  });
});
