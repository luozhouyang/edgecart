import type { MetadataValue } from "@edgecart/contract";
import { describe, expect, test } from "vitest";

import {
  AdminApiError,
  createAdminApi,
  createAdminRequest,
  uploadAdminImage,
} from "../../packages/admin-api/src/index.ts";
import {
  createStorefrontApi,
  createStorefrontRequest,
  fetchStorefrontConfig,
} from "../../packages/storefront-api/src/index.ts";
import {
  decryptMarketplaceToken,
  encryptMarketplaceToken,
  MarketplaceApi,
  MarketplaceApiError,
} from "../../packages/marketplace-api/src/index.ts";
import {
  MARKETPLACE_MAX_BUNDLE_BYTES,
  sha256Hex,
} from "../../packages/marketplace-contract/src/index.ts";

interface FetchCall {
  input: RequestInfo | URL;
  init?: RequestInit;
}

function jsonResponse(body: MetadataValue, status = 200): Response {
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

describe("admin-api", () => {
  test("sends store, content type and idempotency headers", async () => {
    const fake = fakeFetch(() => jsonResponse({ ok: true }));
    const request = createAdminRequest({
      storeId: "store_1",
      apiBaseUrl: "https://shop.test/api/",
      fetch: fake.fetch,
    });
    const result = await request<{ ok: boolean }>("/products", {
      method: "POST",
      body: { title: "Cap" },
      idempotencyKey: "idem_1",
    });
    expect(result).toEqual({ ok: true });
    expect(fake.calls[0].input).toBe("https://shop.test/api/products");
    const headers = headersOf(fake.calls[0].init);
    expect(headers["x-store-id"]).toBe("store_1");
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["idempotency-key"]).toBe("idem_1");
    expect(fake.calls[0].init?.method).toBe("POST");
    expect(fake.calls[0].init?.body).toBe(JSON.stringify({ title: "Cap" }));
  });

  test("maps API errors and handles 204", async () => {
    const errorFetch = fakeFetch(() =>
      jsonResponse(
        { type: "conflict", message: "Already exists", code: "duplicate" },
        409
      )
    );
    const failing = createAdminRequest({
      storeId: "store_1",
      fetch: errorFetch.fetch,
    });
    await expect(failing("/products", { body: {} })).rejects.toMatchObject({
      name: "AdminApiError",
      status: 409,
      type: "conflict",
      code: "duplicate",
    });
    await expect(failing("/products", { body: {} })).rejects.toBeInstanceOf(
      AdminApiError
    );

    const empty = fakeFetch(() => new Response(null, { status: 204 }));
    const request = createAdminRequest({
      storeId: "store_1",
      fetch: empty.fetch,
    });
    await expect(request("/products/1")).resolves.toBeUndefined();
  });

  test("uploads images as raw bodies", async () => {
    const uploaded = {
      key: "stores/s/a.png",
      url: "/api/uploads/s/a.png",
      contentType: "image/png",
      size: 3,
    };
    const fake = fakeFetch(() => jsonResponse({ upload: uploaded }));
    const file = new File([new Uint8Array([1, 2, 3])], "a.png", {
      type: "image/png",
    });
    const result = await uploadAdminImage(
      { storeId: "store_1", apiBaseUrl: "https://shop.test/api", fetch: fake.fetch },
      file
    );
    expect(result).toEqual(uploaded);
    expect(fake.calls[0].input).toBe("https://shop.test/api/uploads");
    expect(fake.calls[0].init?.body).toBe(file);
    expect(headersOf(fake.calls[0].init)["content-type"]).toBe("image/png");
  });

  test("resource client builds paths and unwraps envelopes", async () => {
    const fake = fakeFetch((url, init) => {
      if (url.includes("?")) {
        return jsonResponse({ products: [], count: 0, offset: 20, limit: 10 });
      }
      if (init?.method === "DELETE") {
        return jsonResponse({ id: "prod_1", object: "product", deleted: true });
      }
      if (url.endsWith("/variants")) {
        return jsonResponse({ variant: { id: "variant_1" } });
      }
      return jsonResponse({ product: { id: "prod_1" } });
    });
    const api = createAdminApi({
      storeId: "store_1",
      apiBaseUrl: "https://shop.test/api",
      fetch: fake.fetch,
    });

    await expect(
      api.products.list({ q: "cap", status: "draft", limit: 10, offset: 20 })
    ).resolves.toMatchObject({ count: 0, offset: 20, limit: 10 });
    expect(fake.calls[0].input).toBe(
      "https://shop.test/api/products?q=cap&status=draft&limit=10&offset=20"
    );

    await expect(api.products.get("prod_1")).resolves.toEqual({ id: "prod_1" });
    expect(fake.calls[1].input).toBe(
      "https://shop.test/api/products/prod_1"
    );

    await expect(
      api.products.create({ title: "Cap" })
    ).resolves.toEqual({ id: "prod_1" });
    expect(fake.calls[2].input).toBe("https://shop.test/api/products");
    expect(fake.calls[2].init?.method).toBe("POST");
    expect(fake.calls[2].init?.body).toBe(JSON.stringify({ title: "Cap" }));

    await expect(
      api.products.update("prod_1", { title: "Cap" })
    ).resolves.toEqual({ id: "prod_1" });
    expect(fake.calls[3].input).toBe(
      "https://shop.test/api/products/prod_1"
    );

    await expect(api.products.delete("prod_1")).resolves.toEqual({
      id: "prod_1",
      object: "product",
      deleted: true,
    });
    expect(fake.calls[4].init?.method).toBe("DELETE");

    await expect(
      api.products.variants.create("prod_1", { title: "Default" })
    ).resolves.toEqual({ id: "variant_1" });
    expect(fake.calls[5].input).toBe(
      "https://shop.test/api/products/prod_1/variants"
    );
  });

  test("order, fulfillment and payment resources", async () => {
    const fake = fakeFetch((url, init) => {
      if (url.includes("/orders?")) {
        return jsonResponse({ orders: [], count: 0, offset: 0, limit: 10 });
      }
      if (url.endsWith("/orders/ord_1/cancel")) {
        return jsonResponse({ order: { id: "ord_1", status: "canceled" } });
      }
      if (
        url.endsWith("/orders/ord_1/fulfillments") &&
        init?.method === "POST"
      ) {
        return jsonResponse({ fulfillment: { id: "ful_1" } });
      }
      if (url.endsWith("/orders/ord_1/fulfillments")) {
        return jsonResponse({ fulfillments: [{ id: "ful_1" }] });
      }
      if (url.endsWith("/orders/ord_1")) {
        return jsonResponse({ order: { id: "ord_1" } });
      }
      if (url.endsWith("/fulfillments/ful_1/ship")) {
        return jsonResponse({ fulfillment: { id: "ful_1", status: "shipped" } });
      }
      if (url.includes("/payment-collections?")) {
        return jsonResponse({
          paymentCollections: [{ id: "pc_1" }],
          count: 1,
          offset: 0,
          limit: 1,
        });
      }
      if (url.endsWith("/payments/pay_1/capture")) {
        return jsonResponse({ paymentCollection: { id: "pc_1" } });
      }
      return jsonResponse({});
    });
    const api = createAdminApi({
      storeId: "store_1",
      apiBaseUrl: "https://shop.test/api",
      fetch: fake.fetch,
    });

    await expect(
      api.orders.list({
        status: "pending",
        paymentStatus: "authorized",
        limit: 10,
      })
    ).resolves.toMatchObject({ count: 0 });
    expect(fake.calls[0].input).toBe(
      "https://shop.test/api/orders?status=pending&paymentStatus=authorized&limit=10"
    );

    await expect(api.orders.get("ord_1")).resolves.toEqual({ id: "ord_1" });
    expect(fake.calls[1].input).toBe("https://shop.test/api/orders/ord_1");

    await expect(api.orders.cancel("ord_1")).resolves.toMatchObject({
      status: "canceled",
    });
    expect(fake.calls[2].input).toBe(
      "https://shop.test/api/orders/ord_1/cancel"
    );

    await expect(api.orders.fulfillments.list("ord_1")).resolves.toEqual([
      { id: "ful_1" },
    ]);
    expect(fake.calls[3].input).toBe(
      "https://shop.test/api/orders/ord_1/fulfillments"
    );

    await expect(
      api.orders.fulfillments.create("ord_1", {
        items: [{ id: "item_1", quantity: 1 }],
      })
    ).resolves.toEqual({ id: "ful_1" });
    expect(fake.calls[4].input).toBe(
      "https://shop.test/api/orders/ord_1/fulfillments"
    );
    expect(fake.calls[4].init?.method).toBe("POST");

    await expect(
      api.fulfillments.ship("ful_1", { trackingNumbers: ["TRACK"] })
    ).resolves.toMatchObject({ status: "shipped" });
    expect(fake.calls[5].input).toBe(
      "https://shop.test/api/fulfillments/ful_1/ship"
    );

    const collections = await api.paymentCollections.list({
      orderId: "ord_1",
      limit: 1,
    });
    expect(collections.paymentCollections[0]).toEqual({ id: "pc_1" });
    expect(fake.calls[6].input).toBe(
      "https://shop.test/api/payment-collections?orderId=ord_1&limit=1"
    );

    await expect(
      api.payments.capture(
        "pay_1",
        { amount: 1000 },
        { idempotencyKey: "idem_1" }
      )
    ).resolves.toEqual({ id: "pc_1" });
    expect(fake.calls[7].input).toBe(
      "https://shop.test/api/payments/pay_1/capture"
    );
    expect(headersOf(fake.calls[7].init)["idempotency-key"]).toBe("idem_1");
  });

  test("customer addresses and customer group membership resources", async () => {
    const fake = fakeFetch((url, init) => {
      const method = init?.method ?? "GET";
      if (url.endsWith("/customers?limit=20&offset=40&q=ada")) {
        return jsonResponse({
          customers: [],
          count: 0,
          offset: 40,
          limit: 20,
        });
      }
      if (url.endsWith("/customers/cus_1/segments")) {
        return jsonResponse({
          customerSegments: [{ id: "cseg_1", name: "VIP" }],
        });
      }
      if (
        url.endsWith("/gift-cards?customerId=cus_1&orderId=ord_1&limit=5")
      ) {
        return jsonResponse({ giftCards: [], count: 0, offset: 0, limit: 5 });
      }
      if (url.endsWith("/customers/cus_1/addresses")) {
        expect(method).toBe("POST");
        return jsonResponse({ address: { id: "cuaddr_1" } });
      }
      if (url.endsWith("/customers/cus_1/addresses/cuaddr_1")) {
        if (method === "DELETE") {
          return jsonResponse({
            id: "cuaddr_1",
            object: "address",
            deleted: true,
          });
        }
        if (method === "POST") {
          return jsonResponse({
            address: { id: "cuaddr_1", addressName: "Work" },
          });
        }
        return jsonResponse({
          address: { id: "cuaddr_1", addressName: "Home" },
        });
      }
      if (url.endsWith("/customer-groups?limit=10&offset=20")) {
        return jsonResponse({
          customerGroups: [],
          count: 0,
          offset: 20,
          limit: 10,
        });
      }
      if (url.endsWith("/customers/cus_1/groups")) {
        return jsonResponse({
          customerGroups: [{ id: "cgrp_1", name: "VIP", customersCount: 1 }],
        });
      }
      if (url.endsWith("/customer-groups/cgrp_1/customers")) {
        if (method === "POST") {
          const body = JSON.parse(String(init?.body)) as {
            add?: string[];
            remove?: string[];
          };
          return jsonResponse({
            customerGroup: {
              id: "cgrp_1",
              customersCount: body.remove ? 0 : 1,
            },
          });
        }
        return jsonResponse({ customerIds: ["cus_1"], count: 1 });
      }
      return jsonResponse({});
    });
    const api = createAdminApi({
      storeId: "store_1",
      apiBaseUrl: "https://shop.test/api",
      fetch: fake.fetch,
    });

    await expect(
      api.customers.list({ q: "ada", limit: 20, offset: 40 })
    ).resolves.toMatchObject({ count: 0, offset: 40, limit: 20 });
    expect(fake.calls[0].input).toBe(
      "https://shop.test/api/customers?limit=20&offset=40&q=ada"
    );

    const addressInput = {
      firstName: "Ada",
      lastName: "Lovelace",
      address1: "1 Main St",
      city: "London",
      countryCode: "GB",
      isDefaultShipping: true,
    };
    await expect(
      api.customers.addresses.create("cus_1", addressInput)
    ).resolves.toEqual({ id: "cuaddr_1" });
    expect(fake.calls[1].input).toBe(
      "https://shop.test/api/customers/cus_1/addresses"
    );
    expect(fake.calls[1].init?.method).toBe("POST");
    expect(fake.calls[1].init?.body).toBe(JSON.stringify(addressInput));

    await expect(
      api.customers.addresses.get("cus_1", "cuaddr_1")
    ).resolves.toEqual({ id: "cuaddr_1", addressName: "Home" });
    expect(fake.calls[2].input).toBe(
      "https://shop.test/api/customers/cus_1/addresses/cuaddr_1"
    );

    await expect(
      api.customers.addresses.update("cus_1", "cuaddr_1", addressInput)
    ).resolves.toEqual({ id: "cuaddr_1", addressName: "Work" });
    expect(fake.calls[3].input).toBe(
      "https://shop.test/api/customers/cus_1/addresses/cuaddr_1"
    );
    expect(fake.calls[3].init?.method).toBe("POST");

    await expect(
      api.customers.addresses.delete("cus_1", "cuaddr_1")
    ).resolves.toEqual({
      id: "cuaddr_1",
      object: "address",
      deleted: true,
    });
    expect(fake.calls[4].init?.method).toBe("DELETE");

    await expect(
      api.customerGroups.list({ limit: 10, offset: 20 })
    ).resolves.toMatchObject({ count: 0, offset: 20, limit: 10 });
    expect(fake.calls[5].input).toBe(
      "https://shop.test/api/customer-groups?limit=10&offset=20"
    );

    await expect(
      api.customerGroups.members.list("cgrp_1")
    ).resolves.toEqual({ customerIds: ["cus_1"], count: 1 });
    expect(fake.calls[6].input).toBe(
      "https://shop.test/api/customer-groups/cgrp_1/customers"
    );

    await expect(
      api.customerGroups.members.add("cgrp_1", { add: ["cus_1"] })
    ).resolves.toMatchObject({ id: "cgrp_1", customersCount: 1 });
    expect(fake.calls[7].input).toBe(
      "https://shop.test/api/customer-groups/cgrp_1/customers"
    );
    expect(fake.calls[7].init?.method).toBe("POST");
    expect(fake.calls[7].init?.body).toBe(JSON.stringify({ add: ["cus_1"] }));

    await expect(
      api.customerGroups.members.remove("cgrp_1", ["cus_1"])
    ).resolves.toMatchObject({ id: "cgrp_1", customersCount: 0 });
    expect(fake.calls[8].input).toBe(
      "https://shop.test/api/customer-groups/cgrp_1/customers"
    );
    expect(fake.calls[8].init?.method).toBe("POST");
    expect(fake.calls[8].init?.body).toBe(
      JSON.stringify({ remove: ["cus_1"] })
    );

    await expect(api.customers.groups("cus_1")).resolves.toEqual([
      { id: "cgrp_1", name: "VIP", customersCount: 1 },
    ]);
    expect(fake.calls[9].input).toBe(
      "https://shop.test/api/customers/cus_1/groups"
    );

    await expect(api.customers.segments("cus_1")).resolves.toEqual([
      { id: "cseg_1", name: "VIP" },
    ]);
    expect(fake.calls[10].input).toBe(
      "https://shop.test/api/customers/cus_1/segments"
    );

    await expect(
      api.giftCards.list({ customerId: "cus_1", orderId: "ord_1", limit: 5 })
    ).resolves.toMatchObject({ count: 0 });
    expect(fake.calls[11].input).toBe(
      "https://shop.test/api/gift-cards?customerId=cus_1&orderId=ord_1&limit=5"
    );
  });

  test("customer stats rebuild posts to the rebuild route", async () => {
    const fake = fakeFetch((url, init) => {
      expect(url).toBe("https://shop.test/api/customer-stats/rebuild");
      expect(init?.method).toBe("POST");
      expect(init?.body).toBeUndefined();
      return jsonResponse({ customers: 2, orders: 5 });
    });
    const api = createAdminApi({
      storeId: "store_1",
      apiBaseUrl: "https://shop.test/api",
      fetch: fake.fetch,
    });

    await expect(api.customerStats.rebuild()).resolves.toEqual({
      customers: 2,
      orders: 5,
    });
    expect(fake.calls).toHaveLength(1);
    expect(headersOf(fake.calls[0].init)["x-store-id"]).toBe("store_1");
  });
});

describe("storefront-api", () => {
  test("sends the publishable key and supports a custom api base", async () => {
    const fake = fakeFetch(() => jsonResponse({ products: [], count: 0 }));
    const request = createStorefrontRequest("pk_test", {
      apiBaseUrl: "https://shop.test/api",
      fetch: fake.fetch,
    });
    await request("/products");
    expect(fake.calls[0].input).toBe("https://shop.test/api/products");
    expect(headersOf(fake.calls[0].init)["x-publishable-api-key"]).toBe(
      "pk_test"
    );
  });

  test("bootstraps storefront config without a key", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        store: {
          id: "store_1",
          name: "Demo",
          handle: "demo",
          description: null,
          logoUrl: null,
        },
        defaultRegion: null,
        defaultCurrencyCode: null,
      })
    );
    const config = await fetchStorefrontConfig("demo", {
      apiBaseUrl: "https://shop.test/api",
      fetch: fake.fetch,
    });
    expect(config.store.handle).toBe("demo");
    expect(fake.calls[0].input).toBe(
      "https://shop.test/api/storefront-config?handle=demo"
    );
    expect(headersOf(fake.calls[0].init)["x-publishable-api-key"]).toBe(
      undefined
    );
  });

  test("resource client builds paths and unwraps envelopes", async () => {
    const fake = fakeFetch((url, init) => {
      if (url.includes("/store/products?")) {
        return jsonResponse({
          products: [],
          count: 0,
          offset: 0,
          limit: 10,
        });
      }
      if (
        url.endsWith("/store/carts/cart_1/line-items") &&
        init?.method === "POST"
      ) {
        return jsonResponse({ cart: { id: "cart_1" } });
      }
      if (url.endsWith("/store/carts/cart_1/complete")) {
        return jsonResponse({ order: { id: "ord_1" } });
      }
      if (url.endsWith("/store/payment-providers")) {
        return jsonResponse({
          paymentProviders: [{ id: "manual" }],
          publishableKey: null,
        });
      }
      if (url.includes("/store/shipping-options?")) {
        return jsonResponse({ shippingOptions: [{ id: "so_1" }] });
      }
      return jsonResponse({ customer: null });
    });
    const api = createStorefrontApi({
      publishableKey: "pk_test",
      apiBaseUrl: "https://shop.test/api",
      fetch: fake.fetch,
    });

    await expect(
      api.products.list({ q: "cap", limit: 10 })
    ).resolves.toMatchObject({ count: 0 });
    expect(fake.calls[0].input).toBe(
      "https://shop.test/api/store/products?q=cap&limit=10"
    );
    expect(headersOf(fake.calls[0].init)["x-publishable-api-key"]).toBe(
      "pk_test"
    );

    await expect(
      api.carts.lineItems.add("cart_1", { variantId: "var_1", quantity: 2 })
    ).resolves.toEqual({ id: "cart_1" });
    expect(fake.calls[1].input).toBe(
      "https://shop.test/api/store/carts/cart_1/line-items"
    );
    expect(fake.calls[1].init?.body).toBe(
      JSON.stringify({ variantId: "var_1", quantity: 2 })
    );

    await expect(
      api.carts.complete("cart_1", { idempotencyKey: "idem_1" })
    ).resolves.toEqual({ id: "ord_1" });
    expect(
      headersOf(fake.calls[2].init)["idempotency-key"]
    ).toBe("idem_1");

    await expect(api.paymentProviders.get()).resolves.toMatchObject({
      paymentProviders: [{ id: "manual" }],
    });
    await expect(
      api.shippingOptions.list({ cartId: "cart_1" })
    ).resolves.toEqual([{ id: "so_1" }]);
    expect(fake.calls[4].input).toBe(
      "https://shop.test/api/store/shipping-options?cartId=cart_1"
    );

    await expect(api.customers.get()).resolves.toBeNull();
  });
});

describe("marketplace-api", () => {
  test("uses public catalog and authenticated instance requests", async () => {
    const fake = fakeFetch((url) => {
      if (url.includes("/catalog")) {
        return jsonResponse({ items: [], next_cursor: null });
      }
      return jsonResponse({ release: { id: "rel_1" }, installable: true });
    });
    const api = new MarketplaceApi({
      origin: "https://marketplace.test",
      accessToken: "tok_1",
      fetch: fake.fetch,
    });

    await expect(api.getCatalog({ q: "loyalty", channel: "stable" })).resolves
      .toEqual({ items: [], next_cursor: null });
    const catalogCall = fake.calls[0];
    expect(catalogCall.input).toBe(
      "https://marketplace.test/api/v1/catalog?q=loyalty&channel=stable"
    );
    expect(headersOf(catalogCall.init).authorization).toBeUndefined();

    await api.getReleasePreflight("mrel_1", { verify: false });
    const releaseCall = fake.calls[1];
    expect(releaseCall.input).toBe(
      "https://marketplace.test/api/v1/instance/releases/mrel_1"
    );
    expect(headersOf(releaseCall.init).authorization).toBe("Bearer tok_1");
  });

  test("downloads artifacts with a size cap and hash check", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const hash = await sha256Hex(bytes.buffer as ArrayBuffer);
    const fake = fakeFetch(() => new Response(bytes));
    const api = new MarketplaceApi({
      origin: "https://marketplace.test",
      accessToken: "tok_1",
      fetch: fake.fetch,
    });
    await expect(api.downloadArtifact("mrel_1", hash)).resolves.toEqual(bytes);

    await expect(api.downloadArtifact("mrel_1", "b".repeat(64))).rejects
      .toMatchObject({ code: "marketplace_bundle_mismatch" });
  });

  test("rejects declared oversized artifacts before reading the body", async () => {
    const fake = fakeFetch(
      () =>
        new Response(null, {
          headers: {
            "content-length": String(MARKETPLACE_MAX_BUNDLE_BYTES + 1),
          },
        })
    );
    const api = new MarketplaceApi({
      origin: "https://marketplace.test",
      accessToken: "tok_1",
      fetch: fake.fetch,
    });
    await expect(api.downloadArtifact("mrel_1")).rejects.toMatchObject({
      code: "marketplace_artifact_too_large",
    });
  });

  test("maps API errors and uses a bare-origin key endpoint", async () => {
    const fake = fakeFetch((url) => {
      if (url.endsWith("/.well-known/edgecart-marketplace-keys.json")) {
        return jsonResponse({
          issuer: "https://marketplace.test",
          contract_version: "1.0.0",
          keys: [],
        });
      }
      return jsonResponse(
        { error: { code: "marketplace_auth_failed", message: "Reconnect" } },
        401
      );
    });
    const api = new MarketplaceApi({
      origin: "https://marketplace.test",
      accessToken: "bad",
      trustedKeys: { mp_test: "AAAA" },
      fetch: fake.fetch,
    });
    await expect(api.getKeySet()).resolves.toMatchObject({
      issuer: "https://marketplace.test",
      contract_version: "1.0.0",
    });
    expect(fake.calls[0].input).toBe(
      "https://marketplace.test/.well-known/edgecart-marketplace-keys.json"
    );
    await expect(api.getReleasePreflight("mrel_1")).rejects.toMatchObject({
      status: 401,
      code: "marketplace_auth_failed",
    });
    await expect(api.getReleasePreflight("mrel_1")).rejects.toBeInstanceOf(
      MarketplaceApiError
    );
  });

  test("starts device authorization with form encoding", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        device_code: "dev",
        user_code: "ABCD",
        verification_uri: "https://marketplace.test/connect",
        expires_in: 600,
        interval: 5,
      })
    );
    const api = new MarketplaceApi({
      origin: "https://marketplace.test",
      fetch: fake.fetch,
    });
    const response = await api.requestDeviceAuthorization({
      client_id: "edgecart-instance",
      instance_origin: "https://shop.test",
      store_id: "store_1",
      store_label: "Demo",
      scope: "catalog:read",
    });
    expect(response.user_code).toBe("ABCD");
    expect(fake.calls[0].input).toBe(
      "https://marketplace.test/api/v1/oauth/device_authorization"
    );
    expect(headersOf(fake.calls[0].init)["content-type"]).toBe(
      "application/x-www-form-urlencoded"
    );
    expect(fake.calls[0].init?.body).toContain("store_id=store_1");
  });

  test("maps RFC 8628 OAuth errors to stable codes", async () => {
    const fake = fakeFetch(() =>
      jsonResponse(
        {
          error: "authorization_pending",
          error_description: "Waiting for approval",
        },
        400
      )
    );
    const api = new MarketplaceApi({
      origin: "https://marketplace.test",
      fetch: fake.fetch,
    });
    await expect(api.pollDeviceToken("dev_1")).rejects.toMatchObject({
      code: "authorization_pending",
      message: "Waiting for approval",
      status: 400,
    });
  });

  test("sends the instance update request shape", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        contract_version: "1.0.0",
        checked_at: "2026-12-04T00:00:00.000Z",
        revocations_seq: 7,
        results: [],
      })
    );
    const api = new MarketplaceApi({
      origin: "https://marketplace.test",
      accessToken: "tok_1",
      fetch: fake.fetch,
    });
    await api.checkUpdates({
      contract_version: "1.0.0",
      edgecart_version: "0.1.0",
      store: { id: "store_1" },
      plugins: [{ plugin_id: "acme.loyalty", version: "1.2.0" }],
    });
    const body = JSON.parse(String(fake.calls[0].init?.body));
    expect(body).toEqual({
      contract_version: "1.0.0",
      edgecart_version: "0.1.0",
      store: { id: "store_1" },
      plugins: [{ plugin_id: "acme.loyalty", version: "1.2.0" }],
    });
  });

  test("encrypts marketplace tokens with a keyed envelope", async () => {
    const cipher = await encryptMarketplaceToken("k1", "access-token");
    expect(cipher).toMatch(/^mptok:v1:/);
    expect(cipher).not.toContain("access-token");
    await expect(decryptMarketplaceToken("k1", cipher)).resolves.toBe(
      "access-token"
    );
    await expect(decryptMarketplaceToken("k2", cipher)).rejects.toThrow();
  });

  test("verification calls fail closed without trusted keys", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({ release: {}, installable: true })
    );
    const api = new MarketplaceApi({
      origin: "https://marketplace.test",
      accessToken: "tok_1",
      fetch: fake.fetch,
    });
    await expect(api.getReleasePreflight("mrel_1")).rejects.toMatchObject({
      code: "marketplace_trust_not_configured",
    });
    expect("getRevocations" in api).toBe(false);
    expect("verifyRevocationResponse" in api).toBe(false);
  });
});
