import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import app from "../../apps/edgecart/src/server/app.ts";
import { cart, order, orderItem, orderLineItem } from "../../packages/commerce/src/index.ts";
import type { FulfillmentDTO, FulfillmentLabelDTO } from "@edgecart/contract";
import { resetDatabase, seedPricedVariant } from "./helpers";

/**
 * Admin HTTP surface driven through the real Hono app with a real Better Auth
 * session: authorization, store scoping, admin-only mutations, idempotent
 * replay, and the fulfillment lifecycle the admin order page calls.
 */

const PASSWORD = "supersecret123";
const OWNER_EMAIL = "owner@example.com";

let cookie = "";
let storeId = "";
let lineId = "";

async function signUpAndSignIn(email: string): Promise<string> {
  const signUp = await app.request("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({ email, password: PASSWORD, name: email }),
  });
  if (signUp.status !== 200) {
    throw new Error(`sign-up failed: ${await signUp.text()}`);
  }

  // Verification email delivery is out of scope here; the schema row is the
  // same one a real click would set.
  await env.DB.prepare("update user set email_verified = 1 where email = ?")
    .bind(email)
    .run();

  const signIn = await app.request("http://localhost/api/auth/sign-in/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (signIn.status !== 200) {
    throw new Error(`sign-in failed: ${await signIn.text()}`);
  }
  // The session cookie is the first Set-Cookie header, which carries the
  // signed session token; later headers are unrelated preferences.
  const setCookie = signIn.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/better-auth\.session_token=[^;]+/);
  if (!match) {
    throw new Error("no session cookie issued");
  }
  return match[0];
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  storeId = seeded.storeId;

  cookie = await signUpAndSignIn(OWNER_EMAIL);
  await env.DB.prepare(
    "insert into store_member (id, store_id, user_id, role) values ('stmem_owner', ?, (select id from user where email = ?), 'owner')"
  )
    .bind(storeId, OWNER_EMAIL)
    .run();

  // An order with one line item to fulfill.
  await seeded.db.insert(cart).values({
    id: "cart_admin_http",
    storeId,
    currencyCode: "usd",
  } as never);
  await seeded.db.insert(order).values({
    id: "ord_admin_http",
    storeId,
    cartId: "cart_admin_http",
    displayId: 1,
    currencyCode: "usd",
    email: OWNER_EMAIL,
  } as never);
  lineId = "item_line_http";
  await seeded.db.insert(orderLineItem).values({
    id: lineId,
    storeId,
    orderId: "ord_admin_http",
    title: "Test product",
    quantity: 1,
    unitPrice: 5_000,
    requiresShipping: false,
  } as never);
  await seeded.db.insert(orderItem).values({
    id: "oi_http",
    storeId,
    orderId: "ord_admin_http",
    itemId: lineId,
    unitPrice: 5_000,
    quantity: 1,
  } as never);
});

async function adminRequest(
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-store-id", storeId);
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  // Pass the real bindings: the drain route reads the queue producer from
  // `c.env` directly instead of falling back to the worker global.
  return await app.request(`http://localhost/api${path}`, { ...init, headers }, env);
}

describe("admin authorization", () => {
  test("rejects requests without a session", async () => {
    const res = await app.request("http://localhost/api/orders", {
      headers: { "x-store-id": storeId },
    });
    expect(res.status).toBe(401);
  });

  test("hides a store the user is not a member of", async () => {
    const other = await signUpAndSignIn("stranger@example.com");
    const res = await app.request("http://localhost/api/orders", {
      headers: { cookie: other, "x-store-id": storeId },
    });
    expect(res.status).toBe(404);
  });

  test("a viewer cannot capture payments", async () => {
    const viewer = await signUpAndSignIn("viewer@example.com");
    await env.DB.prepare(
      "insert into store_member (id, store_id, user_id, role) values ('stmem_viewer', ?, (select id from user where email = ?), 'viewer')"
    )
      .bind(storeId, "viewer@example.com")
      .run();

    const res = await app.request(
      "http://localhost/api/payments/pay_x/capture",
      {
        method: "POST",
        headers: {
          cookie: viewer,
          "x-store-id": storeId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ amount: 100 }),
      }
    );
    expect(res.status).toBe(404);
  });
});

describe("admin order routes", () => {
  test("lists and reads the store's orders", async () => {
    const list = await adminRequest("/orders");
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      orders: { id: string }[];
      count: number;
    };
    expect(body.orders.map((row) => row.id)).toEqual(["ord_admin_http"]);
    expect(body.count).toBe(1);

    const detail = await adminRequest("/orders/ord_admin_http");
    expect(detail.status).toBe(200);
    const orderBody = (await detail.json()) as { order: { id: string } };
    expect(orderBody.order.id).toBe("ord_admin_http");
  });

  test("an unknown order id is a 404", async () => {
    const res = await adminRequest("/orders/ord_missing");
    expect(res.status).toBe(404);
  });
});

describe("admin fulfillment routes", () => {
  test("fulfills, ships, and delivers over HTTP", async () => {
    const created = await adminRequest("/orders/ord_admin_http/fulfillments", {
      method: "POST",
      body: JSON.stringify({
        items: [{ id: lineId, quantity: 1 }],
        requires_shipping: false,
      }),
    });
    expect(created.status).toBe(201);
    const { fulfillment } = (await created.json()) as {
      fulfillment: { id: string };
    };

    const list = await adminRequest("/orders/ord_admin_http/fulfillments");
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as {
      fulfillments: FulfillmentDTO[];
    };
    expect(listBody.fulfillments).toHaveLength(1);

    const shipped = await adminRequest(`/fulfillments/${fulfillment.id}/ship`, {
      method: "POST",
      body: JSON.stringify({ tracking_numbers: ["TRACK-HTTP"] }),
    });
    expect(shipped.status).toBe(200);
    const shippedBody = (await shipped.json()) as {
      fulfillment: {
        shipped_at: string | null;
        labels: FulfillmentLabelDTO[];
      };
    };
    expect(shippedBody.fulfillment.shipped_at).not.toBeNull();
    expect(shippedBody.fulfillment.labels).toHaveLength(1);

    const delivered = await adminRequest(
      `/fulfillments/${fulfillment.id}/deliver`,
      { method: "POST", body: JSON.stringify({}) }
    );
    expect(delivered.status).toBe(200);

    const orderAfter = await adminRequest("/orders/ord_admin_http");
    const orderBody = (await orderAfter.json()) as {
      order: { fulfillment_status: string };
    };
    expect(orderBody.order.fulfillment_status).toBe("delivered");
  });

  test("over-fulfillment is rejected with a client error", async () => {
    const res = await adminRequest("/orders/ord_admin_http/fulfillments", {
      method: "POST",
      body: JSON.stringify({
        items: [{ id: lineId, quantity: 5 }],
        requires_shipping: false,
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { type: string };
    expect(body.type).toBe("invalid_data");
  });
});

describe("admin outbox drain", () => {
  test("fans out webhook and email rows for drained events", async () => {
    const now = Date.now();
    await env.DB.prepare(
      `insert into outbox_event
         (id, store_id, event_type, aggregate_type, aggregate_id, payload,
          status, attempts, available_at, created_at, updated_at)
       values (?, ?, 'order.created', 'order', ?, ?, 'pending', 0, ?, ?, ?)`
    )
      .bind(
        "obx_manual_drain",
        storeId,
        "ord_admin_http",
        JSON.stringify({ order_id: "ord_admin_http" }),
        now - 1_000,
        now - 1_000,
        now - 1_000
      )
      .run();

    const res = await adminRequest("/outbox-events/drain?limit=10", {
      method: "POST",
    });
    expect(res.status).toBe(200);

    const delivery = await env.DB.prepare(
      `select recipient, status, template from email_delivery
       where order_id = 'ord_admin_http'`
    ).first<{ recipient: string; status: string; template: string }>();
    expect(delivery).toMatchObject({
      recipient: OWNER_EMAIL,
      status: "pending",
      template: "order_confirmation",
    });

    const event = await env.DB.prepare(
      "select status from outbox_event where id = 'obx_manual_drain'"
    ).first<{ status: string }>();
    expect(event?.status).toBe("processed");
  });
});

describe("admin idempotency", () => {
  test("replays a mutation with the same Idempotency-Key", async () => {
    const key = "idem-fulfill-1";
    const post = () =>
      adminRequest("/orders/ord_admin_http/fulfillments", {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify({
          items: [{ id: lineId, quantity: 1 }],
          requires_shipping: false,
        }),
      });

    const first = await post();
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { fulfillment: { id: string } };

    const replay = await post();
    expect(replay.status).toBe(201);
    const replayBody = (await replay.json()) as {
      fulfillment: { id: string };
    };
    // A replay returns the original result and does not fulfill twice.
    expect(replayBody.fulfillment.id).toBe(firstBody.fulfillment.id);

    const list = await adminRequest("/orders/ord_admin_http/fulfillments");
    const listBody = (await list.json()) as {
      fulfillments: FulfillmentDTO[];
    };
    expect(listBody.fulfillments).toHaveLength(1);
  });

  test("rejects reusing a key with a different request body", async () => {
    const key = "idem-body-mismatch";
    const first = await adminRequest(
      "/orders/ord_admin_http/fulfillments",
      {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify({
          items: [{ id: lineId, quantity: 1 }],
          requires_shipping: false,
        }),
      }
    );
    expect(first.status).toBe(201);

    const mismatch = await adminRequest(
      "/orders/ord_admin_http/fulfillments",
      {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify({
          items: [{ id: lineId, quantity: 2 }],
          requires_shipping: false,
        }),
      }
    );
    expect(mismatch.status).toBe(422);
    const body = (await mismatch.json()) as { code: string };
    expect(body.code).toBe("idempotency_key_reuse");
  });

  test("a different key performs a second mutation", async () => {
    // Two different keys on a fully-fulfilled line must both reach the
    // service; the second fails its own invariant rather than replaying.
    const body = JSON.stringify({
      items: [{ id: lineId, quantity: 1 }],
      requires_shipping: false,
    });
    const first = await adminRequest("/orders/ord_admin_http/fulfillments", {
      method: "POST",
      headers: { "Idempotency-Key": "idem-a" },
      body,
    });
    expect(first.status).toBe(201);

    const second = await adminRequest("/orders/ord_admin_http/fulfillments", {
      method: "POST",
      headers: { "Idempotency-Key": "idem-b" },
      body,
    });
    expect(second.status).toBe(400);
  });
});

describe("admin mutation origin policy", () => {
  test("rejects a cookie-authenticated mutation from another origin", async () => {
    const response = await app.request(
      "http://localhost/api/plugins/installs",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookie,
          Origin: "https://evil.example",
          "x-store-id": storeId,
        },
        body: JSON.stringify({}),
      }
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("csrf_origin_rejected");
  });
});
