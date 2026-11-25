import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";

import type { CommerceDatabase } from "../packages/commerce/src/db.ts";
import type { OutboxEventDTO } from "../packages/commerce/src/dto/observability.ts";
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
} from "../packages/commerce/src/index.ts";

const require = createRequire(
  new URL("../apps/edgecart/package.json", import.meta.url)
);
const { drizzle } = require("drizzle-orm/better-sqlite3");
const Database = require("better-sqlite3");

function createDatabase(): {
  db: CommerceDatabase;
  sqlite: InstanceType<typeof Database>;
} {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    create table webhook_endpoint (
      id text primary key not null,
      store_id text not null,
      url text not null,
      secret text not null,
      description text,
      events text not null,
      active integer default 1 not null,
      created_at integer default (unixepoch() * 1000) not null,
      updated_at integer default (unixepoch() * 1000) not null
    );
    create unique index uq_webhook_endpoint_store_url
      on webhook_endpoint (store_id, url);
    create table webhook_delivery (
      id text primary key not null,
      store_id text not null,
      endpoint_id text not null,
      event_id text not null,
      event_type text not null,
      event text not null,
      status text default 'pending' not null,
      attempts integer default 0 not null,
      next_attempt_at integer default (unixepoch() * 1000) not null,
      last_attempt_at integer,
      response_status integer,
      error text,
      delivered_at integer,
      created_at integer default (unixepoch() * 1000) not null,
      updated_at integer default (unixepoch() * 1000) not null
    );
    create unique index uq_webhook_delivery_endpoint_event
      on webhook_delivery (endpoint_id, event_id);
  `);

  return {
    db: drizzle(sqlite) as unknown as CommerceDatabase,
    sqlite,
  };
}

function event(overrides: Partial<OutboxEventDTO> = {}): OutboxEventDTO {
  return {
    id: "obx_1",
    store_id: "store_1",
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
  assert.equal(
    parseWebhookUrl("https://example.com/hooks/orders"),
    "https://example.com/hooks/orders"
  );
  assert.throws(() => parseWebhookUrl("http://localhost:3000/hook"));
  assert.throws(() => parseWebhookUrl("http://localhost./hook"));
  assert.throws(() => parseWebhookUrl("http://127.0.0.1/hook"));
  assert.throws(() => parseWebhookUrl("http://127.0.0.1./hook"));
  assert.throws(() => parseWebhookUrl("http://10.1.2.3/hook"));
  assert.throws(() => parseWebhookUrl("http://192.168.1.5/hook"));
  assert.throws(() => parseWebhookUrl("http://169.254.169.254/latest"));
  assert.throws(() => parseWebhookUrl("http://[::1]/hook"));
  assert.throws(() => parseWebhookUrl("ftp://example.com/hook"));
  assert.throws(() =>
    parseWebhookUrl(`https://user:${"pass"}@example.com/hook`)
  );
});

test("webhook events require a bounded, valid list", () => {
  assert.deepEqual(parseWebhookEvents(["order.created", "*"]), [
    "order.created",
    "*",
  ]);
  assert.deepEqual(parseWebhookEvents(undefined, ["*"]), ["*"]);
  assert.throws(() => parseWebhookEvents([]));
  assert.throws(() => parseWebhookEvents(["bad event"]));
  assert.throws(() => parseWebhookEvents("order.created"));
  assert.throws(() => parseWebhookEvents(["ok", "x".repeat(101)]));
  // Fan-out matches exact names; a pattern would silently subscribe to
  // nothing, so it is rejected instead.
  assert.throws(() => parseWebhookEvents(["order.*"]));
  assert.throws(() => parseWebhookEvents(["order.created*"]));
});

test("endpoint secrets are returned once, rotated, and redacted on reads", async () => {
  const { db } = createDatabase();
  const created = await createWebhookEndpointForStore(db, "store_1", {
    url: "https://example.com/hooks",
    events: ["order.created"],
    description: "Order sync",
  });

  assert.ok(created.secret?.startsWith("whsec_"));
  assert.equal(created.events[0], "order.created");
  assert.notEqual(created.secret_redacted, created.secret);

  const rotated = await rotateWebhookEndpointSecretForStore(
    db,
    "store_1",
    created.id
  );
  assert.ok(rotated.secret?.startsWith("whsec_"));
  assert.notEqual(rotated.secret, created.secret);

  const fetched = await getWebhookEndpointForStore(
    db,
    "store_1",
    created.id
  );
  assert.equal(fetched.secret, undefined);
  assert.equal(
    fetched.secret_redacted,
    redactWebhookSecret(rotated.secret!)
  );
});

test("fan-out is idempotent and delivery signs the exact body", async () => {
  const { db } = createDatabase();
  const orderEndpoint = await createWebhookEndpointForStore(
    db,
    "store_1",
    {
      url: "https://example.com/orders",
      events: ["order.created"],
    }
  );
  const allEndpoint = await createWebhookEndpointForStore(db, "store_1", {
    url: "https://example.com/all",
    events: ["*"],
  });
  await createWebhookEndpointForStore(db, "store_1", {
    url: "https://example.com/refunds",
    events: ["payment.refunded"],
  });

  const outbox = event();
  assert.equal(await fanOutWebhookDeliveriesForEvent(db, outbox), 2);
  assert.equal(await fanOutWebhookDeliveriesForEvent(db, outbox), 0);

  const requests: { url: string; body: string; headers: Headers }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    requests.push({
      url: String(url),
      body: String(init?.body),
      headers,
    });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;

  const now = new Date(Date.now() + 60_000);
  const result = await deliverPendingWebhookDeliveries(db, {
    fetcher,
    now,
  });
  assert.deepEqual(result, { attempted: 2, delivered: 2, failed: 0 });
  assert.equal(requests.length, 2);

  for (const request of requests) {
    const header = request.headers.get("x-edgecart-signature");
    assert.ok(header);
    const parts = header!.split(",");
    const timestamp = parts[0].slice(2);
    const provided = parts[1].slice(3);
    const secret =
      request.url === "https://example.com/orders"
        ? orderEndpoint.secret!
        : allEndpoint.secret!;
    const expected = createHmac("sha256", secret)
      .update(`${timestamp}.${request.body}`)
      .digest("hex");
    assert.equal(provided, expected);

    const body = JSON.parse(request.body);
    assert.equal(body.id, outbox.id);
    assert.equal(body.type, "order.created");
    assert.equal(body.data.order_id, "order_1");
    assert.equal(
      request.headers.get("x-edgecart-event-id"),
      outbox.id
    );
  }
});

test("purge removes old terminal deliveries but keeps pending rows", async () => {
  const { db, sqlite } = createDatabase();
  await createWebhookEndpointForStore(db, "store_1", {
    url: "https://example.com/hooks",
    events: ["order.created"],
  });
  await fanOutWebhookDeliveriesForEvent(
    db,
    event({ id: "obx_old_delivered" })
  );
  await fanOutWebhookDeliveriesForEvent(db, event({ id: "obx_old_failed" }));
  await fanOutWebhookDeliveriesForEvent(db, event({ id: "obx_old_pending" }));

  const old = Date.now() - 40 * 24 * 60 * 60 * 1000;
  const update = sqlite.prepare(
    "update webhook_delivery set created_at = ?, status = ? where event_id = ?"
  );
  update.run(old, "delivered", "obx_old_delivered");
  update.run(old, "failed", "obx_old_failed");
  update.run(old, "pending", "obx_old_pending");

  const result = await purgeWebhookDeliveries(db, { olderThanDays: 30 });
  assert.equal(result.deleted, 2);
  assert.equal(result.batches, 1);

  const rows = sqlite
    .prepare("select event_id, status from webhook_delivery")
    .all() as { event_id: string; status: string }[];
  assert.deepEqual(rows, [{ event_id: "obx_old_pending", status: "pending" }]);
});

test("failed delivery backs off, respects the attempt cap, and 410 disables", async () => {
  const { db, sqlite } = createDatabase();
  await createWebhookEndpointForStore(db, "store_1", {
    url: "https://example.com/hooks",
    events: ["order.created"],
  });
  await fanOutWebhookDeliveriesForEvent(db, event());

  let status = 500;
  const fetcher = (async () => new Response("", { status })) as typeof fetch;
  const now = new Date(Date.now() + 60_000);

  const first = await deliverPendingWebhookDeliveries(db, {
    fetcher,
    now,
  });
  assert.deepEqual(first, { attempted: 1, delivered: 0, failed: 1 });
  let row = sqlite
    .prepare("select status, attempts, next_attempt_at from webhook_delivery")
    .get() as {
    status: string;
    attempts: number;
    next_attempt_at: number;
  };
  assert.equal(row.status, "pending");
  assert.equal(row.attempts, 1);
  assert.ok(row.next_attempt_at > now.getTime());

  // Exhaust the retry budget without waiting for real backoff windows.
  sqlite
    .prepare(
      "update webhook_delivery set attempts = 4, next_attempt_at = ?"
    )
    .run(now.getTime());
  status = 410;
  const last = await deliverPendingWebhookDeliveries(db, {
    fetcher,
    now: new Date(now.getTime() + 1),
  });
  assert.deepEqual(last, { attempted: 1, delivered: 0, failed: 1 });
  row = sqlite
    .prepare("select status, attempts from webhook_delivery")
    .get() as { status: string; attempts: number };
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, 5);

  const endpoint = sqlite
    .prepare("select active from webhook_endpoint")
    .get() as { active: number };
  assert.equal(endpoint.active, 0);
});
