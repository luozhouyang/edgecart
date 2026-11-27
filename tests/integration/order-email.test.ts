import { beforeEach, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import type { OutboxEventDTO } from "../../packages/commerce/src/dto/observability.ts";
import {
  deliverPendingEmailDeliveries,
  EMAIL_MAX_ATTEMPTS,
  enqueueOrderConfirmationEmail,
  fanOutEmailDeliveriesForEvent,
  order as orderTable,
  purgeEmailDeliveries,
  type EmailDeliveryDTO,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant, testDb } from "./helpers";

beforeEach(resetDatabase);

const STORE_ID = "str_test";

let displayIdSequence = 0;

async function seedOrder(
  overrides: {
    id?: string;
    email?: string | null;
    noNotification?: boolean | null;
  } = {}
): Promise<string> {
  const id = overrides.id ?? "order_email_1";
  displayIdSequence += 1;
  await testDb()
    .insert(orderTable)
    .values({
      id,
      storeId: STORE_ID,
      cartId: `cart_${id}`,
      displayId: displayIdSequence,
      currencyCode: "usd",
      email:
        overrides.email === undefined ? "Buyer@Example.com" : overrides.email,
      noNotification: overrides.noNotification ?? null,
    } as never);
  return id;
}

function outboxEvent(
  overrides: Partial<OutboxEventDTO> = {}
): OutboxEventDTO {
  return {
    id: "obx_1",
    store_id: STORE_ID,
    event_type: "order.created",
    aggregate_type: "order",
    aggregate_id: "order_email_1",
    payload: { order_id: "order_email_1" },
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

async function emailRows(): Promise<
  {
    id: string;
    status: string;
    attempts: number;
    recipient: string;
    template: string;
    provider: string | null;
    provider_message_id: string | null;
    next_attempt_at: number;
    sent_at: number | null;
    error: string | null;
  }[]
> {
  const { results } = await env.DB.prepare(
    "select id, status, attempts, recipient, template, provider, provider_message_id, next_attempt_at, sent_at, error from email_delivery order by id"
  ).all<{
    id: string;
    status: string;
    attempts: number;
    recipient: string;
    template: string;
    provider: string | null;
    provider_message_id: string | null;
    next_attempt_at: number;
    sent_at: number | null;
    error: string | null;
  }>();
  return results;
}

test("fans out one pending confirmation per order and stays idempotent", async () => {
  const { db } = await seedPricedVariant();
  await seedOrder();

  expect(
    await fanOutEmailDeliveriesForEvent(db, outboxEvent())
  ).toBe(1);
  // At-least-once outbox delivery: a replay must not queue a second email.
  expect(
    await fanOutEmailDeliveriesForEvent(db, outboxEvent())
  ).toBe(0);

  const rows = await emailRows();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    status: "pending",
    attempts: 0,
    recipient: "buyer@example.com",
    template: "order_confirmation",
  });
});

test("skips orders without an email or with notifications disabled", async () => {
  const { db } = await seedPricedVariant();
  await seedOrder({ id: "order_no_email", email: null });
  await seedOrder({ id: "order_opted_out", noNotification: true });

  expect(
    await enqueueOrderConfirmationEmail(db, STORE_ID, "order_no_email")
  ).toBe(0);
  expect(
    await enqueueOrderConfirmationEmail(db, STORE_ID, "order_opted_out")
  ).toBe(0);
  expect(
    await enqueueOrderConfirmationEmail(db, STORE_ID, "order_missing")
  ).toBe(0);
  expect(await emailRows()).toHaveLength(0);
});

test("ignores events other than order.created", async () => {
  const { db } = await seedPricedVariant();
  await seedOrder();

  expect(
    await fanOutEmailDeliveriesForEvent(
      db,
      outboxEvent({ event_type: "order.canceled" })
    )
  ).toBe(0);
  expect(await emailRows()).toHaveLength(0);
});

test("delivers a due email once and records the provider message id", async () => {
  const { db } = await seedPricedVariant();
  await seedOrder();
  await fanOutEmailDeliveriesForEvent(db, outboxEvent());

  const delivered: EmailDeliveryDTO[] = [];
  const now = new Date();
  const result = await deliverPendingEmailDeliveries(db, {
    now,
    deliver: async (delivery) => {
      delivered.push(delivery);
      return { ok: true, provider: "fake", messageId: "msg_1" };
    },
  });

  expect(result).toEqual({ attempted: 1, sent: 1, failed: 0, skipped: 0 });
  expect(delivered[0]).toMatchObject({
    recipient: "buyer@example.com",
    order_id: "order_email_1",
    template: "order_confirmation",
  });

  const [row] = await emailRows();
  expect(row.status).toBe("sent");
  expect(row.attempts).toBe(1);
  expect(row.provider).toBe("fake");
  expect(row.provider_message_id).toBe("msg_1");
  expect(row.sent_at).not.toBeNull();

  // A sent row is never selected again.
  const replay = await deliverPendingEmailDeliveries(db, {
    now,
    deliver: async () => {
      throw new Error("must not be called");
    },
  });
  expect(replay.attempted).toBe(0);
});

test("backs off after a retryable failure and exhausts the budget", async () => {
  const { db } = await seedPricedVariant();
  await seedOrder();
  await fanOutEmailDeliveriesForEvent(db, outboxEvent());

  // Past the row's `next_attempt_at` so the sweep picks it up.
  const now = new Date(Date.now() + 1_000);
  const fail = async () => ({
    ok: false as const,
    error: "smtp unavailable",
  });

  const first = await deliverPendingEmailDeliveries(db, {
    now,
    deliver: fail,
  });
  expect(first).toEqual({
    attempted: 1,
    sent: 0,
    failed: 1,
    skipped: 0,
  });

  let [row] = await emailRows();
  expect(row.status).toBe("pending");
  expect(row.attempts).toBe(1);
  expect(row.error).toBe("smtp unavailable");
  expect(row.next_attempt_at).toBeGreaterThan(now.getTime());

  // Still backing off at the same instant.
  const early = await deliverPendingEmailDeliveries(db, {
    now,
    deliver: fail,
  });
  expect(early.attempted).toBe(0);

  // Exhaust the retry budget without waiting for the backoff window.
  await env.DB.prepare(
    "update email_delivery set attempts = ?, next_attempt_at = ?"
  )
    .bind(EMAIL_MAX_ATTEMPTS - 1, now.getTime())
    .run();
  const last = await deliverPendingEmailDeliveries(db, {
    now,
    deliver: fail,
  });
  expect(last.failed).toBe(1);

  [row] = await emailRows();
  expect(row.status).toBe("failed");
  expect(row.attempts).toBe(EMAIL_MAX_ATTEMPTS);
});

test("permanent failures are skipped without further retries", async () => {
  const { db } = await seedPricedVariant();
  await seedOrder();
  await fanOutEmailDeliveriesForEvent(db, outboxEvent());

  const result = await deliverPendingEmailDeliveries(db, {
    deliver: async () => ({
      ok: false,
      permanent: true,
      error: "recipient opted out",
    }),
  });
  expect(result.skipped).toBe(1);

  const [row] = await emailRows();
  expect(row.status).toBe("skipped");
  expect(row.error).toBe("recipient opted out");

  const replay = await deliverPendingEmailDeliveries(db, {
    deliver: async () => {
      throw new Error("must not be called");
    },
  });
  expect(replay.attempted).toBe(0);
});

test("a concurrently claimed row is not delivered twice", async () => {
  const { db } = await seedPricedVariant();
  await seedOrder();
  await fanOutEmailDeliveriesForEvent(db, outboxEvent());

  const now = new Date();
  let signalStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });

  const sends: string[] = [];
  const first = deliverPendingEmailDeliveries(db, {
    now,
    deliver: async (delivery) => {
      sends.push(delivery.id);
      signalStarted();
      await blocked;
      return { ok: true };
    },
  });

  // The first sweep has claimed the row by the time its sender runs.
  await started;
  const second = await deliverPendingEmailDeliveries(db, {
    now,
    deliver: async (delivery) => {
      sends.push(delivery.id);
      return { ok: true };
    },
  });
  expect(second.attempted).toBe(0);

  release();
  const firstResult = await first;
  expect(firstResult.sent).toBe(1);
  expect(sends).toHaveLength(1);
  expect((await emailRows())[0].status).toBe("sent");
});

test("purging removes old terminal rows but keeps pending ones", async () => {
  const { db } = await seedPricedVariant();
  await seedOrder({ id: "order_a" });
  await seedOrder({ id: "order_b" });
  await seedOrder({ id: "order_c" });
  await fanOutEmailDeliveriesForEvent(
    db,
    outboxEvent({ payload: { order_id: "order_a" } })
  );
  await fanOutEmailDeliveriesForEvent(
    db,
    outboxEvent({ id: "obx_2", payload: { order_id: "order_b" } })
  );
  await fanOutEmailDeliveriesForEvent(
    db,
    outboxEvent({ id: "obx_3", payload: { order_id: "order_c" } })
  );

  const old = Date.now() - 40 * 24 * 60 * 60 * 1000;
  for (const [orderId, status] of [
    ["order_a", "sent"],
    ["order_b", "failed"],
    // order_c stays pending
  ] as const) {
    await env.DB.prepare(
      "update email_delivery set status = ?, created_at = ? where order_id = ?"
    )
      .bind(status, old, orderId)
      .run();
  }
  await env.DB.prepare(
    "update email_delivery set created_at = ? where order_id = 'order_c'"
  )
    .bind(old)
    .run();

  const result = await purgeEmailDeliveries(db, { olderThanDays: 30 });
  expect(result.deleted).toBe(2);

  const rows = await emailRows();
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe("pending");
});
