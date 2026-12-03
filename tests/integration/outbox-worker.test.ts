import { beforeEach, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import {
  createExecutionContext,
  createMessageBatch,
  createScheduledController,
  getQueueResult,
  waitOnExecutionContext,
} from "cloudflare:test";

import worker, {
  type OutboxWorkerEnv,
} from "../../apps/edgecart/workers/outbox/src/index.ts";
import { resetDatabase } from "./helpers";
import type { Metadata, MetadataValue } from "../../packages/commerce/src/index.ts";

/**
 * The outbox worker runs against the real bindings: queue handlers go through
 * the official `MessageBatch` helper so ack/retry state is inspected exactly
 * as Cloudflare sees it, and the cron handler drains real D1 rows.
 */

beforeEach(async () => {
  await resetDatabase();
});

const workerEnv: OutboxWorkerEnv = env;

/** Captures the worker's structured logs without touching the real console. */
async function captureConsole(
  run: () => Promise<void>
): Promise<{ logs: string[]; errors: string[] }> {
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;

  console.log = (...args: MetadataValue[]) => {
    logs.push(args.map((arg) => String(arg)).join(" "));
  };
  console.error = (...args: MetadataValue[]) => {
    errors.push(args.map((arg) => String(arg)).join(" "));
  };

  try {
    await run();
    return { logs, errors };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

test("queue consumer acks valid and unknown event types with one log line each", async () => {
  const batch = createMessageBatch<MetadataValue>("edgecart-outbox", [
    {
      id: "msg_1",
      timestamp: Date.now(),
      attempts: 1,
      body: {
        id: "obx_1",
        event_type: "order.placed",
        store_id: "store_1",
        aggregate_type: "order",
        aggregate_id: "order_1",
        attempts: 1,
      },
    },
    {
      id: "msg_2",
      timestamp: Date.now(),
      attempts: 1,
      body: {
        // Unknown event types must stay forward compatible (ack, don't retry).
        id: "obx_2",
        event_type: "future.event",
        store_id: "store_2",
        aggregate_type: "future",
        aggregate_id: "future_1",
      },
    },
  ]);
  const ctx = createExecutionContext();

  const { logs, errors } = await captureConsole(() =>
    worker.queue(batch, workerEnv, ctx)
  );
  const result = await getQueueResult(batch, ctx);

  expect(errors).toEqual([]);
  expect(logs.length).toBe(2);

  const first: Metadata = JSON.parse(logs[0]);
  expect(first.event).toBe("outbox.queue.delivered");
  expect(first.event_id).toBe("obx_1");
  expect(first.event_type).toBe("order.placed");
  expect(first.store_id).toBe("store_1");
  expect(first.aggregate_type).toBe("order");
  expect(first.aggregate_id).toBe("order_1");
  expect(first.attempts).toBe(1);

  const second: Metadata = JSON.parse(logs[1]);
  expect(second.event_id).toBe("obx_2");
  expect(second.event_type).toBe("future.event");
  expect(second.store_id).toBe("store_2");

  expect(result.explicitAcks).toEqual(["msg_1", "msg_2"]);
  expect(result.ackAll).toBe(false);
  expect(result.retryBatch.retry).toBe(false);
  expect(result.retryMessages).toEqual([]);
});

test("queue consumer throws on malformed payloads so they retry or DLQ", async () => {
  const batch = createMessageBatch<MetadataValue>("edgecart-outbox", [
    {
      id: "msg_ok",
      timestamp: Date.now(),
      attempts: 1,
      body: {
        id: "obx_ok",
        event_type: "order.placed",
        store_id: "store_1",
      },
    },
    {
      // Missing id.
      id: "msg_missing_id",
      timestamp: Date.now(),
      attempts: 1,
      body: {
        event_type: "order.placed",
        store_id: "store_2",
      },
    },
    {
      // Not an object at all.
      id: "msg_not_object",
      timestamp: Date.now(),
      attempts: 1,
      body: "not-a-message",
    },
  ]);
  const ctx = createExecutionContext();

  const { errors } = await captureConsole(async () => {
    await expect(worker.queue(batch, workerEnv, ctx)).rejects.toThrow(
      /Malformed outbox queue message msg_missing_id/
    );
  });
  // The ack flags live on the batch, so they are still inspectable after the
  // handler throws. Cloudflare retries the messages left unacked when the
  // handler throws; nothing is retried explicitly.
  const result = await getQueueResult(batch, ctx);

  expect(result.explicitAcks).toEqual(["msg_ok"]);
  expect(result.ackAll).toBe(false);
  expect(result.retryMessages).toEqual([]);
  expect(result.retryBatch.retry).toBe(false);

  expect(errors.length).toBe(2);
  const firstError: Metadata = JSON.parse(errors[0]);
  expect(firstError.event).toBe("outbox.queue.invalid");
  expect(firstError.message_id).toBe("msg_missing_id");
  const secondError: Metadata = JSON.parse(errors[1]);
  expect(secondError.message_id).toBe("msg_not_object");
});

test("scheduled handler drains pending outbox events into processed rows", async () => {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "insert into store (id, name, handle) values (?, ?, ?)"
    ).bind("store_sched", "Scheduled store", "scheduled-store"),
    env.DB.prepare(
      `insert into outbox_event
         (id, store_id, event_type, aggregate_type, aggregate_id, payload,
          status, attempts, available_at, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`
    ).bind(
      "obx_sched_1",
      "store_sched",
      "order.placed",
      "order",
      "order_sched_1",
      JSON.stringify({ order_id: "order_sched_1" }),
      now - 1_000,
      now - 1_000,
      now - 1_000
    ),
    env.DB.prepare(
      `insert into outbox_event
         (id, store_id, event_type, aggregate_type, aggregate_id, payload,
          status, attempts, available_at, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`
    ).bind(
      "obx_sched_2",
      "store_sched",
      "order.placed",
      "order",
      "order_sched_2",
      JSON.stringify({ order_id: "order_sched_2" }),
      now - 1_000,
      now - 1_000,
      now - 1_000
    ),
  ]);

  const ctx = createExecutionContext();
  const controller = createScheduledController({ cron: "* * * * *" });

  const { logs, errors } = await captureConsole(() =>
    worker.scheduled(controller, workerEnv, ctx)
  );
  await waitOnExecutionContext(ctx);

  // A successful queue publish marks the row processed on the same tick.
  const rows = await env.DB.prepare(
    `select id, status, attempts, processed_at
     from outbox_event order by id`
  ).all<{
    id: string;
    status: string;
    attempts: number;
    processed_at: number | null;
  }>();
  expect(
    rows.results.map(({ id, status, attempts }) => ({ id, status, attempts }))
  ).toEqual([
    {
      id: "obx_sched_1",
      status: "processed",
      attempts: 1,
    },
    {
      id: "obx_sched_2",
      status: "processed",
      attempts: 1,
    },
  ]);
  expect(
    rows.results.every((row) => typeof row.processed_at === "number")
  ).toBe(true);

  // No matching webhook endpoints: the delivery sweep still ran without
  // producing rows or failing the tick.
  const deliveries = await env.DB.prepare(
    "select count(*) as count from webhook_delivery"
  ).first<{ count: number }>();
  expect(deliveries?.count).toBe(0);

  const drainLog = logs
    .map((line): Metadata => JSON.parse(line))
    .find((line) => line.event === "outbox.drain");
  expect(drainLog).toMatchObject({
    stores: 1,
    drained: 2,
    webhook_deliveries: 0,
    error_count: 0,
    failed_store_ids: [],
  });
  const deliverLog = logs
    .map((line): Metadata => JSON.parse(line))
    .find((line) => line.event === "webhook.deliver");
  expect(deliverLog).toMatchObject({ attempted: 0, delivered: 0, failed: 0 });
  // The drain, delivery sweep, and both purges succeed, so nothing is logged
  // as an error.
  expect(errors).toEqual([]);
});

test("scheduled handler queues and sends the order confirmation email", async () => {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "insert into store (id, name, handle) values (?, ?, ?)"
    ).bind("store_mail", "Mail store", "mail-store"),
    env.DB.prepare(
      "insert into currency (code, symbol, symbol_native, name, decimal_digits, rounding) values ('usd', '$', '$', 'US Dollar', 2, 0)"
    ),
    env.DB.prepare(
      `insert into "order"
         (id, store_id, cart_id, display_id, currency_code, email,
          payment_status, status, fulfillment_status, version, is_draft_order,
          created_at, updated_at)
       values (?, ?, ?, ?, 'usd', ?, 'authorized', 'pending', 'not_fulfilled',
               1, 0, ?, ?)`
    ).bind(
      "order_mail_1",
      "store_mail",
      "cart_mail_1",
      101,
      "Buyer@Example.com",
      now,
      now
    ),
    env.DB.prepare(
      `insert into outbox_event
         (id, store_id, event_type, aggregate_type, aggregate_id, payload,
          status, attempts, available_at, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`
    ).bind(
      "obx_mail_1",
      "store_mail",
      "order.created",
      "order",
      "order_mail_1",
      JSON.stringify({ order_id: "order_mail_1" }),
      now - 1_000,
      now - 1_000,
      now - 1_000
    ),
  ]);

  const ctx = createExecutionContext();
  const controller = createScheduledController({ cron: "* * * * *" });
  const { logs, errors } = await captureConsole(() =>
    worker.scheduled(controller, workerEnv, ctx)
  );
  await waitOnExecutionContext(ctx);

  expect(errors).toEqual([]);

  const delivery = await env.DB.prepare(
    `select status, attempts, recipient, template, provider,
            provider_message_id, sent_at, error
     from email_delivery where order_id = 'order_mail_1'`
  ).first<{
    status: string;
    attempts: number;
    recipient: string;
    template: string;
    provider: string;
    provider_message_id: string | null;
    sent_at: number | null;
    error: string | null;
  }>();
  expect(delivery).toMatchObject({
    status: "sent",
    attempts: 1,
    recipient: "buyer@example.com",
    template: "order_confirmation",
    provider: "cloudflare_email",
    error: null,
  });
  expect(delivery?.provider_message_id).toBeTruthy();
  expect(delivery?.sent_at).not.toBeNull();

  const emailLog = logs
    .map((line): Metadata => JSON.parse(line))
    .find((line) => line.event === "email.deliver");
  expect(emailLog).toMatchObject({
    provider: "cloudflare_email",
    attempted: 1,
    sent: 1,
  });
});
