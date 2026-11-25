import { test } from "node:test";
import assert from "node:assert/strict";

import worker from "../apps/edgecart/workers/outbox/src/index.ts";

interface FakeMessage {
  id: string;
  body: unknown;
  acked: boolean;
  ack(): void;
}

function createBatch(bodies: unknown[]): FakeMessage[] {
  return bodies.map((body, index) => {
    const message: FakeMessage = {
      id: `msg_${index}`,
      body,
      acked: false,
      ack() {
        message.acked = true;
      },
    };
    return message;
  });
}

async function runQueue(messages: FakeMessage[]): Promise<void> {
  const handler = worker.queue;
  assert.ok(handler);
  await handler(
    { messages } as never,
    {} as never,
    {} as never
  );
}

/** Captures the worker's structured logs without touching the real console. */
async function captureConsole<T>(
  run: () => Promise<T>
): Promise<{ value: T; logs: string[]; errors: string[] }> {
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;

  console.log = (...args: unknown[]) => {
    logs.push(args.map((arg) => String(arg)).join(" "));
  };
  console.error = (...args: unknown[]) => {
    errors.push(args.map((arg) => String(arg)).join(" "));
  };

  try {
    return { value: await run(), logs, errors };
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
}

test("queue consumer acks valid and unknown event types with one log line each", async () => {
  const messages = createBatch([
    {
      id: "obx_1",
      event_type: "order.placed",
      store_id: "store_1",
      aggregate_type: "order",
      aggregate_id: "order_1",
      attempts: 1,
    },
    {
      // Unknown event types must stay forward compatible (ack, don't retry).
      id: "obx_2",
      event_type: "future.event",
      store_id: "store_2",
      aggregate_type: "future",
      aggregate_id: "future_1",
    },
  ]);

  const { logs, errors } = await captureConsole(() => runQueue(messages));

  assert.deepEqual(errors, []);
  assert.equal(logs.length, 2);

  const first = JSON.parse(logs[0]);
  assert.equal(first.event, "outbox.queue.delivered");
  assert.equal(first.event_id, "obx_1");
  assert.equal(first.event_type, "order.placed");
  assert.equal(first.store_id, "store_1");
  assert.equal(first.aggregate_type, "order");
  assert.equal(first.aggregate_id, "order_1");
  assert.equal(first.attempts, 1);

  const second = JSON.parse(logs[1]);
  assert.equal(second.event_id, "obx_2");
  assert.equal(second.event_type, "future.event");
  assert.equal(second.store_id, "store_2");

  assert.equal(messages[0].acked, true);
  assert.equal(messages[1].acked, true);
});

test("queue consumer throws on malformed payloads so they retry or DLQ", async () => {
  const messages = createBatch([
    {
      id: "obx_ok",
      event_type: "order.placed",
      store_id: "store_1",
    },
    // Missing id.
    {
      event_type: "order.placed",
      store_id: "store_2",
    },
    // Not an object at all.
    "not-a-message",
  ]);

  const { errors } = await captureConsole(async () => {
    await assert.rejects(
      runQueue(messages),
      /Malformed outbox queue message msg_1/
    );
  });

  // Valid messages are acked before the throw so they are not retried.
  assert.equal(messages[0].acked, true);
  assert.equal(messages[1].acked, false);
  assert.equal(messages[2].acked, false);

  assert.equal(errors.length, 2);
  const firstError = JSON.parse(errors[0]);
  assert.equal(firstError.event, "outbox.queue.invalid");
  assert.equal(firstError.message_id, "msg_1");
  const secondError = JSON.parse(errors[1]);
  assert.equal(secondError.message_id, "msg_2");
});
