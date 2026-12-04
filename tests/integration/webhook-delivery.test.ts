import { beforeEach, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { createHmac } from "node:crypto";

import type { OutboxEventDTO } from "@edgecart/contract";
import {
  createWebhookEndpointForStore,
  deliverPendingWebhookDeliveries,
  fanOutWebhookDeliveriesForEvent,
  getWebhookEndpointForStore,
  parseWebhookEvents,
  parseWebhookUrl,
  purgeWebhookDeliveries,
  redactWebhookSecret,
  rotateWebhookEndpointSecretForStore,
} from "../../packages/commerce/src/index.ts";
import { createWebhookEndpointSchema } from "../../packages/api-schemas/src/index.ts";
import { resetDatabase, testDb } from "./helpers";

const STORE_ID = "store_1";

beforeEach(async () => {
  await resetDatabase();
  // Both webhook tables reference `store`, so the owner must exist before any
  // endpoint can be created or a delivery fanned out.
  await env.DB.prepare(
    "insert into store (id, name, handle) values (?, ?, ?)"
  )
    .bind(STORE_ID, "Test store", "test-store")
    .run();
});

function event(overrides: Partial<OutboxEventDTO> = {}): OutboxEventDTO {
  return {
    id: "obx_1",
    store_id: STORE_ID,
    event_type: "order.created",
    aggregate_type: "order",
    aggregate_id: "order_1",
    payload: { order_id: "order_1", total: 1000 },
    status: "processed",
    attempts: 1,
    available_at: "2026-01-01T00:00:00.000Z",
    processed_at: "2026-01-01T00:00:00.000Z",
    error: null,
    metadata: {},
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("webhook URLs reject local and private targets", () => {
  expect(parseWebhookUrl("https://example.com/hooks/orders")).toBe(
    "https://example.com/hooks/orders"
  );
  expect(() => parseWebhookUrl("http://localhost:3000/hook")).toThrow();
  expect(() => parseWebhookUrl("http://localhost./hook")).toThrow();
  expect(() => parseWebhookUrl("http://127.0.0.1/hook")).toThrow();
  expect(() => parseWebhookUrl("http://127.0.0.1./hook")).toThrow();
  expect(() => parseWebhookUrl("http://10.1.2.3/hook")).toThrow();
  expect(() => parseWebhookUrl("http://192.168.1.5/hook")).toThrow();
  expect(() => parseWebhookUrl("http://169.254.169.254/latest")).toThrow();
  expect(() => parseWebhookUrl("http://[::1]/hook")).toThrow();
  expect(() => parseWebhookUrl("ftp://example.com/hook")).toThrow();
  expect(() =>
    parseWebhookUrl(`https://user:${"pass"}@example.com/hook`)
  ).toThrow();
});

test("webhook events require a bounded, valid list", () => {
  expect(parseWebhookEvents(["order.created", "*"])).toEqual([
    "order.created",
    "*",
  ]);
  // A missing list defaults to every event at the request boundary.
  expect(
    createWebhookEndpointSchema.parse({ url: "https://example.com/hooks" })
      .events
  ).toEqual(["*"]);
  expect(
    createWebhookEndpointSchema.safeParse({
      url: "https://example.com/hooks",
      events: [],
    }).success
  ).toBe(false);
  expect(() => parseWebhookEvents(["bad event"])).toThrow();
  expect(
    createWebhookEndpointSchema.safeParse({
      url: "https://example.com/hooks",
      events: "order.created",
    }).success
  ).toBe(false);
  expect(() => parseWebhookEvents(["ok", "x".repeat(101)])).toThrow();
  // Fan-out matches exact names; a pattern would silently subscribe to
  // nothing, so it is rejected instead.
  expect(() => parseWebhookEvents(["order.*"])).toThrow();
  expect(() => parseWebhookEvents(["order.created*"])).toThrow();
});

test("endpoint secrets are returned once, rotated, and redacted on reads", async () => {
  const db = testDb();
  const created = await createWebhookEndpointForStore(
    db,
    STORE_ID,
    createWebhookEndpointSchema.parse({
      url: "https://example.com/hooks",
      events: ["order.created"],
      description: "Order sync",
    })
  );

  expect(created.secret).toMatch(/^whsec_[0-9a-f]{64}$/);
  expect(created.events[0]).toBe("order.created");
  expect(created.secret_redacted).not.toBe(created.secret);

  const rotated = await rotateWebhookEndpointSecretForStore(
    db,
    STORE_ID,
    created.id
  );
  expect(rotated.secret).toMatch(/^whsec_[0-9a-f]{64}$/);
  expect(rotated.secret).not.toBe(created.secret);

  const fetched = await getWebhookEndpointForStore(db, STORE_ID, created.id);
  expect(fetched.secret).toBeUndefined();
  expect(fetched.secret_redacted).toBe(
    redactWebhookSecret(rotated.secret!)
  );
});

test("fan-out is idempotent and delivery signs the exact body", async () => {
  const db = testDb();
  const orderEndpoint = await createWebhookEndpointForStore(
    db,
    STORE_ID,
    createWebhookEndpointSchema.parse({
      url: "https://example.com/orders",
      events: ["order.created"],
    })
  );
  const allEndpoint = await createWebhookEndpointForStore(
    db,
    STORE_ID,
    createWebhookEndpointSchema.parse({
      url: "https://example.com/all",
      events: ["*"],
    })
  );
  await createWebhookEndpointForStore(
    db,
    STORE_ID,
    createWebhookEndpointSchema.parse({
      url: "https://example.com/refunds",
      events: ["payment.refunded"],
    })
  );

  const outbox = event();
  expect(await fanOutWebhookDeliveriesForEvent(db, outbox)).toBe(2);
  // The unique (endpoint_id, event_id) index makes a repeated fan-out a no-op.
  expect(await fanOutWebhookDeliveriesForEvent(db, outbox)).toBe(0);

  const requests: { url: string; body: string; headers: Headers }[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    requests.push({
      url: String(url),
      body: String(init?.body),
      headers: new Headers(init?.headers),
    });
    return new Response("ok", { status: 200 });
  };

  const now = new Date(Date.now() + 60_000);
  const result = await deliverPendingWebhookDeliveries(db, {
    fetcher,
    now,
  });
  expect(result).toEqual({ attempted: 2, delivered: 2, failed: 0 });
  expect(requests).toHaveLength(2);

  for (const request of requests) {
    const header = request.headers.get("x-edgecart-signature") ?? "";
    const [timestampPart, signaturePart] = header.split(",");
    expect(timestampPart).toMatch(/^t=\d+$/);
    expect(signaturePart).toMatch(/^v1=[0-9a-f]{64}$/);
    const timestamp = timestampPart.slice(2);
    const provided = signaturePart.slice(3);
    const secret =
      request.url === "https://example.com/orders"
        ? orderEndpoint.secret!
        : allEndpoint.secret!;
    const expected = createHmac("sha256", secret)
      .update(`${timestamp}.${request.body}`)
      .digest("hex");
    expect(provided).toBe(expected);

    const body = JSON.parse(request.body) as {
      id: string;
      type: string;
      data: { order_id: string };
    };
    expect(body.id).toBe(outbox.id);
    expect(body.type).toBe("order.created");
    expect(body.data.order_id).toBe("order_1");
    expect(request.headers.get("x-edgecart-event-id")).toBe(outbox.id);
  }
});

test("purge removes old terminal deliveries but keeps pending rows", async () => {
  const db = testDb();
  await createWebhookEndpointForStore(
    db,
    STORE_ID,
    createWebhookEndpointSchema.parse({
      url: "https://example.com/hooks",
      events: ["order.created"],
    })
  );
  await fanOutWebhookDeliveriesForEvent(
    db,
    event({ id: "obx_old_delivered" })
  );
  await fanOutWebhookDeliveriesForEvent(db, event({ id: "obx_old_failed" }));
  await fanOutWebhookDeliveriesForEvent(db, event({ id: "obx_old_pending" }));

  // Age the rows directly: the service only creates deliveries "now", so a
  // direct D1 update is the only way to reach the retention cutoff.
  const old = Date.now() - 40 * 24 * 60 * 60 * 1000;
  for (const [eventId, status] of [
    ["obx_old_delivered", "delivered"],
    ["obx_old_failed", "failed"],
    ["obx_old_pending", "pending"],
  ] as const) {
    await env.DB.prepare(
      "update webhook_delivery set created_at = ?, status = ? where event_id = ?"
    )
      .bind(old, status, eventId)
      .run();
  }

  const result = await purgeWebhookDeliveries(db, { olderThanDays: 30 });
  expect(result.deleted).toBe(2);
  expect(result.batches).toBe(1);

  const { results } = await env.DB.prepare(
    "select event_id, status from webhook_delivery"
  ).all<{ event_id: string; status: string }>();
  expect(results).toEqual([
    { event_id: "obx_old_pending", status: "pending" },
  ]);
});

test("failed delivery backs off, respects the attempt cap, and 410 disables", async () => {
  const db = testDb();
  await createWebhookEndpointForStore(
    db,
    STORE_ID,
    createWebhookEndpointSchema.parse({
      url: "https://example.com/hooks",
      events: ["order.created"],
    })
  );
  await fanOutWebhookDeliveriesForEvent(db, event());

  let status = 500;
  const fetcher: typeof fetch = async () => new Response("", { status });
  const now = new Date(Date.now() + 60_000);

  const first = await deliverPendingWebhookDeliveries(db, { fetcher, now });
  expect(first).toEqual({ attempted: 1, delivered: 0, failed: 1 });

  const retried = await env.DB.prepare(
    "select status, attempts, next_attempt_at from webhook_delivery"
  ).first<{ status: string; attempts: number; next_attempt_at: number }>();
  expect(retried?.status).toBe("pending");
  expect(retried?.attempts).toBe(1);
  expect(retried!.next_attempt_at).toBeGreaterThan(now.getTime());

  // Exhaust the retry budget without waiting for real backoff windows.
  await env.DB.prepare(
    "update webhook_delivery set attempts = 4, next_attempt_at = ?"
  )
    .bind(now.getTime())
    .run();
  status = 410;
  const last = await deliverPendingWebhookDeliveries(db, {
    fetcher,
    now: new Date(now.getTime() + 1),
  });
  expect(last).toEqual({ attempted: 1, delivered: 0, failed: 1 });

  const failed = await env.DB.prepare(
    "select status, attempts from webhook_delivery"
  ).first<{ status: string; attempts: number }>();
  expect(failed?.status).toBe("failed");
  expect(failed?.attempts).toBe(5);

  const endpoint = await env.DB.prepare(
    "select active from webhook_endpoint"
  ).first<{ active: number }>();
  expect(endpoint?.active).toBe(0);
});
