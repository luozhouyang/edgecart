import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  authenticatePublishableKey,
  createApiKeyForStore,
  createCustomerForStore,
  order,
  productSalesChannel,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import {
  createApiKeySchema,
  createCustomerSchema,
} from "../../packages/api-schemas/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const EMAIL = "buyer@example.com";
let cookie = "";
let storeId = "";
let regionId = "";
let variantId = "";
let publishableKey = "";
let db: CommerceDatabase;

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  regionId = seeded.regionId;
  variantId = seeded.variantId;
  cookie = await signUpAndSignIn(EMAIL);
  await addStoreMember(storeId, EMAIL, "viewer");
  const user = await env.DB.prepare("select id from user where email = ?")
    .bind(EMAIL)
    .first<{ id: string }>();
  const created = await createApiKeyForStore(
    db,
    storeId,
    user!.id,
    createApiKeySchema.parse({
      title: "Storefront",
      type: "publishable",
    })
  );
  publishableKey = created.token;

  // The auto-provisioned publishable key gets a default sales channel; the
  // seeded product must be visible in it to be added to a cart.
  const auth = await authenticatePublishableKey(db, publishableKey);
  await db.insert(productSalesChannel).values({
    productId: "prod_test",
    salesChannelId: auth.salesChannelIds[0],
  });
});

async function storefrontRequest(
  path: string,
  init: RequestInit = {},
  authenticated = true
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("x-publishable-api-key", publishableKey);
  if (authenticated) {
    headers.set("cookie", cookie);
  }
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return await app.request(`http://localhost/api${path}`, { ...init, headers });
}

describe("storefront customer account", () => {
  test("links the Better Auth user to a store customer", async () => {
    const created = await storefrontRequest("/store/customer", {
      method: "POST",
    });
    expect(created.status).toBe(200);
    const body = (await created.json()) as {
      customer: {
        id: string;
        email: string;
        has_account: boolean;
        auth_user_id: string;
      };
    };
    expect(body.customer.email).toBe(EMAIL);
    expect(body.customer.has_account).toBe(true);
    expect(body.customer.auth_user_id).toBeTruthy();

    const again = await storefrontRequest("/store/customer", {
      method: "POST",
    });
    const second = (await again.json()) as { customer: { id: string } };
    expect(second.customer.id).toBe(body.customer.id);

    await db.insert(order).values({
      id: "ord_account",
      storeId,
      cartId: "cart_account",
      displayId: 9,
      currencyCode: "usd",
      email: EMAIL,
      customerId: body.customer.id,
    } as never);

    const orders = await storefrontRequest("/store/customer/orders");
    expect(orders.status).toBe(200);
    const orderBody = (await orders.json()) as {
      orders: { id: string }[];
    };
    expect(orderBody.orders.map((entry) => entry.id)).toEqual(["ord_account"]);
  });

  test("links a signed-in buyer's new cart to their customer", async () => {
    const account = await storefrontRequest("/store/customer", {
      method: "POST",
    });
    const accountBody = (await account.json()) as {
      customer: { id: string };
    };

    const created = await storefrontRequest("/store/carts", {
      method: "POST",
      body: JSON.stringify({ region_id: regionId, currency_code: "usd" }),
    });
    expect(created.status).toBe(201);
    const cartBody = (await created.json()) as {
      cart: { customer_id: string | null };
    };
    expect(cartBody.cart.customer_id).toBe(accountBody.customer.id);

    const guest = await storefrontRequest(
      "/store/carts",
      {
        method: "POST",
        body: JSON.stringify({ region_id: regionId, currency_code: "usd" }),
      },
      false
    );
    const guestBody = (await guest.json()) as {
      cart: { customer_id: string | null };
    };
    expect(guestBody.cart.customer_id).toBeNull();
  });

  test("attributes a completed order to the signed-in buyer", async () => {
    // Start as a guest, sign in before checkout, and let completion claim the
    // cart. This is the sign-in-after-adding-to-cart path.
    const created = await storefrontRequest(
      "/store/carts",
      {
        method: "POST",
        body: JSON.stringify({ region_id: regionId, currency_code: "usd" }),
      },
      false
    );
    const cartBody = (await created.json()) as {
      cart: { id: string; customer_id: string | null };
    };
    expect(cartBody.cart.customer_id).toBeNull();
    const cartId = cartBody.cart.id;

    const account = await storefrontRequest("/store/customer", {
      method: "POST",
    });
    const accountBody = (await account.json()) as {
      customer: { id: string };
    };

    const item = await storefrontRequest(`/store/carts/${cartId}/line-items`, {
      method: "POST",
      body: JSON.stringify({ variant_id: variantId, quantity: 1 }),
    });
    expect(item.status).toBe(201);

    const updated = await storefrontRequest(`/store/carts/${cartId}`, {
      method: "POST",
      body: JSON.stringify({
        email: EMAIL,
        shipping_address: {
          first_name: "Buyer",
          last_name: "One",
          address_1: "1 Buyer Street",
          city: "Testville",
          country_code: "us",
        },
      }),
    });
    expect(updated.status).toBe(200);

    const shipping = await storefrontRequest(
      `/store/carts/${cartId}/shipping-methods`,
      {
        method: "POST",
        body: JSON.stringify({ name: "Standard", amount: 0 }),
      }
    );
    expect(shipping.status).toBe(201);

    const collectionRes = await storefrontRequest(
      "/store/payment-collections",
      { method: "POST", body: JSON.stringify({ cart_id: cartId }) }
    );
    expect(collectionRes.status).toBe(201);
    const collectionBody = (await collectionRes.json()) as {
      payment_collection: { id: string };
    };

    const sessionRes = await storefrontRequest(
      `/store/payment-collections/${collectionBody.payment_collection.id}/sessions`,
      { method: "POST", body: JSON.stringify({ provider_id: "manual" }) }
    );
    expect(sessionRes.status).toBe(201);
    const sessionBody = (await sessionRes.json()) as {
      payment_collection: { sessions: { id: string }[] };
    };
    const sessionId = sessionBody.payment_collection.sessions[0].id;

    const authorized = await storefrontRequest(
      `/store/payment-sessions/${sessionId}/authorize`,
      { method: "POST" }
    );
    expect(authorized.status).toBe(200);

    const completed = await storefrontRequest(
      `/store/carts/${cartId}/complete`,
      { method: "POST" }
    );
    expect(completed.status).toBe(200);
    const completedBody = (await completed.json()) as {
      order: { id: string; customer_id: string | null };
    };
    expect(completedBody.order.customer_id).toBe(accountBody.customer.id);

    const orders = await storefrontRequest("/store/customer/orders");
    const ordersBody = (await orders.json()) as {
      orders: { id: string }[];
    };
    expect(ordersBody.orders.map((entry) => entry.id)).toEqual([
      completedBody.order.id,
    ]);
  });

  test("adds and removes a self-service address", async () => {
    const created = await storefrontRequest("/store/customer", {
      method: "POST",
    });
    expect(created.status).toBe(200);

    const address = await storefrontRequest("/store/customer/addresses", {
      method: "POST",
      body: JSON.stringify({
        address_1: "1 Buyer Street",
        city: "Testville",
        country_code: "us",
        is_default_shipping: true,
      }),
    });
    expect(address.status).toBe(201);
    const addressBody = (await address.json()) as { address: { id: string } };

    const customer = await storefrontRequest("/store/customer");
    const customerBody = (await customer.json()) as {
      customer: { addresses: { id: string }[] };
    };
    expect(customerBody.customer.addresses.map((entry) => entry.id)).toEqual([
      addressBody.address.id,
    ]);

    const removed = await storefrontRequest(
      `/store/customer/addresses/${addressBody.address.id}`,
      { method: "DELETE" }
    );
    expect(removed.status).toBe(200);
  });

  test("links an admin-created customer with the same email", async () => {
    const existing = await createCustomerForStore(
      db,
      storeId,
      createCustomerSchema.parse({
        email: EMAIL,
        first_name: "Existing",
      })
    );

    const res = await storefrontRequest("/store/customer", {
      method: "POST",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      customer: { id: string; auth_user_id: string | null };
    };
    expect(body.customer.id).toBe(existing.id);
    expect(body.customer.auth_user_id).toBeTruthy();
  });

  test("refuses to take over a customer linked to another auth user", async () => {
    await createCustomerForStore(
      db,
      storeId,
      createCustomerSchema.parse({
        email: EMAIL,
        auth_user_id: "user_someone_else",
      })
    );

    const res = await storefrontRequest("/store/customer", {
      method: "POST",
    });
    expect(res.status).toBe(409);
  });

  test("requires a signed-in buyer", async () => {
    const res = await storefrontRequest(
      "/store/customer",
      { method: "POST" },
      false
    );
    expect(res.status).toBe(401);
  });
});
