import type { MetadataValue } from "../../packages/commerce-core/src/index.ts";
import { describe, expect, test } from "vitest";

import {
  AdminApiError,
  createAdminRequest,
  uploadAdminImage,
} from "../../packages/admin-api/src/index.ts";
import {
  createStorefrontRequest,
  fetchStorefrontConfig,
} from "../../packages/store-api/src/index.ts";
import {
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
      content_type: "image/png",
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
});

describe("store-api", () => {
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
          logo_url: null,
        },
        default_region: null,
        default_currency_code: null,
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
          marketplace: "https://marketplace.test",
          contract_version: 1,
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
      fetch: fake.fetch,
    });
    await expect(api.getKeySet()).resolves.toMatchObject({
      marketplace: "https://marketplace.test",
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
});
