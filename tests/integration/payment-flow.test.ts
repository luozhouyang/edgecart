import { beforeEach, describe, expect, test } from "vitest";

import { eq, sql } from "drizzle-orm";

import {
  addLineItemToCart,
  addCartShippingMethod,
  authorizePaymentSessionForStore,
  cancelOrderForStore,
  capturePaymentForStore,
  cartLineItem,
  completeCartForStore,
  createCartForStore,
  createPaymentCollectionForStore,
  createPaymentSessionForStore,
  getPaymentCollectionForStore,
  handlePaymentWebhookEvent,
  order,
  orderItem,
  orderLineItem,
  orderReturn,
  outboxEvent,
  paymentCollection,
  paymentSession,
  paymentWebhookEvent,
  refundPaymentForStore,
  updateCartForStore,
  updateCartLineItem,
  type PaymentWebhookEvent,
} from "../../packages/commerce/src/index.ts";
import {
  capturePaymentSchema,
  createPaymentCollectionSchema,
  createPaymentSessionSchema,
  refundPaymentSchema,
} from "../../packages/api-schemas/src/index.ts";
import {
  createFakeExternalProvider,
  resetDatabase,
  seedPaymentCollection,
  seedPricedVariant,
} from "./helpers";
import type { Metadata } from "@edgecart/contract";

beforeEach(async () => {
  await resetDatabase();
});

describe("manual payment provider", () => {
  test("authorizes, captures, and refunds with idempotent retries", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "manual" })
    );
    const session = awaiting.sessions[0];
    expect(session.status).toBe("pending");

    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      session.id
    );
    expect(authorized.authorizedAmount).toBe(10_000);
    expect(authorized.status).toBe("authorized");
    expect(authorized.payments).toHaveLength(1);
    const paymentId = authorized.payments[0].id;

    const captured = await capturePaymentForStore(db, storeId, paymentId, capturePaymentSchema.parse({
      amount: 10_000,
      idempotencyKey: "cap-1",
    }));
    expect(captured.capturedAmount).toBe(10_000);
    expect(captured.status).toBe("completed");
    expect(captured.payments[0].captures).toHaveLength(1);
    expect(captured.payments[0].captures[0].idempotencyKey).toBe("cap-1");

    const captureReplay = await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000, idempotencyKey: "cap-1" })
    );
    expect(captureReplay.capturedAmount).toBe(10_000);
    expect(captureReplay.payments[0].captures).toHaveLength(1);

    const refunded = await refundPaymentForStore(db, storeId, paymentId, refundPaymentSchema.parse({
      amount: 4_000,
      idempotencyKey: "ref-1",
    }));
    expect(refunded.refundedAmount).toBe(4_000);
    expect(refunded.payments[0].refunds).toHaveLength(1);

    const refundReplay = await refundPaymentForStore(db, storeId, paymentId, refundPaymentSchema.parse({
      amount: 4_000,
      idempotencyKey: "ref-1",
    }));
    expect(refundReplay.refundedAmount).toBe(4_000);
    expect(refundReplay.payments[0].refunds).toHaveLength(1);
  });

  test("rejects a second active session for the same collection", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    await createPaymentSessionForStore(db, storeId, collectionId, createPaymentSessionSchema.parse({}));

    await expect(
      createPaymentSessionForStore(db, storeId, collectionId, createPaymentSessionSchema.parse({}))
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("capture and refund derive status from net captured against the order total", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection(10_000);
    const orderId = "ord_payment_status_net";
    await db.batch([
      db.insert(order).values({
        id: orderId,
        storeId,
        cartId: "cart_payment_status_net",
        displayId: 1,
        currencyCode: "usd",
        status: "completed",
      }),
      db.insert(orderLineItem).values({
        id: "item_payment_status_net",
        storeId,
        orderId,
        title: "Test product",
        quantity: 1,
        unitPrice: 10_000,
        requiresShipping: false,
      }),
      db.insert(orderItem).values({
        id: "oi_payment_status_net",
        storeId,
        orderId,
        itemId: "item_payment_status_net",
        unitPrice: 10_000,
        quantity: 1,
      }),
      db
        .update(paymentCollection)
        .set({ orderId })
        .where(eq(paymentCollection.id, collectionId)),
    ]);

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "manual" })
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id
    );
    const paymentId = authorized.payments[0].id;

    const readStatus = async () => {
      const [row] = await db
        .select({ paymentStatus: order.paymentStatus })
        .from(order)
        .where(eq(order.id, orderId));
      return row?.paymentStatus;
    };

    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 4_000, idempotencyKey: "cap-a" })
    );
    expect(await readStatus()).toBe("partially_captured");

    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 6_000, idempotencyKey: "cap-b" })
    );
    expect(await readStatus()).toBe("captured");

    // Shrinking the order below the gross captured total means a small refund
    // still leaves the net collected position covering the order.
    await db
      .update(orderLineItem)
      .set({ unitPrice: 8_000 })
      .where(eq(orderLineItem.id, "item_payment_status_net"));

    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({ amount: 1_000, idempotencyKey: "ref-shrink" })
    );
    expect(await readStatus()).toBe("captured");

    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({ amount: 3_000, idempotencyKey: "ref-partial" })
    );
    expect(await readStatus()).toBe("partially_refunded");

    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({ amount: 6_000, idempotencyKey: "ref-full" })
    );
    expect(await readStatus()).toBe("refunded");
  });

  test("concurrent refunds with the same key move money once", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({})
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id
    );
    const paymentId = authorized.payments[0].id;
    await capturePaymentForStore(db, storeId, paymentId, capturePaymentSchema.parse({}));

    await Promise.all([
      refundPaymentForStore(db, storeId, paymentId, refundPaymentSchema.parse({
        amount: 2_500,
        idempotencyKey: "ref-concurrent",
      })),
      refundPaymentForStore(db, storeId, paymentId, refundPaymentSchema.parse({
        amount: 2_500,
        idempotencyKey: "ref-concurrent",
      })),
    ]);

    const collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refundedAmount).toBe(2_500);
    expect(collection.payments[0].refunds).toHaveLength(1);
  });
});

describe("external payment provider", () => {
  test("replays captures and refunds from stable fallback keys", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    expect(fake.calls.created).toBe(1);
    expect(awaiting.sessions[0].status).toBe("pending_authorization");
    expect(awaiting.sessions[0].data.payment_intent_id).toBe("pi_1");

    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    expect(fake.calls.authorized).toBe(1);
    const paymentId = authorized.payments[0].id;

    const captured = await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );
    expect(fake.calls.captured).toBe(1);
    expect(captured.payments[0].captures).toHaveLength(1);
    expect(captured.payments[0].captures[0].idempotencyKey).toBe(
      `capture:${paymentId}:10000`
    );

    const captureReplay = await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );
    expect(fake.calls.captured).toBe(1);
    expect(captureReplay.payments[0].captures).toHaveLength(1);

    const refunded = await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({ amount: 3_000, idempotencyKey: "refund-key-1" }),
      options
    );
    expect(fake.calls.refunded).toBe(1);
    expect(refunded.payments[0].refunds).toHaveLength(1);
    expect(refunded.payments[0].refunds[0].idempotencyKey).toBe(
      "refund-key-1"
    );

    const refundReplay = await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({ amount: 3_000, idempotencyKey: "refund-key-1" }),
      options
    );
    expect(fake.calls.refunded).toBe(1);
    expect(refundReplay.payments[0].refunds).toHaveLength(1);

    const secondRefund = await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({ amount: 3_000, idempotencyKey: "refund-key-2" }),
      options
    );
    expect(fake.calls.refunded).toBe(2);
    expect(secondRefund.refundedAmount).toBe(6_000);
    expect(secondRefund.payments[0].refunds).toHaveLength(2);
  });

  test("rejects a second capture when the provider captures once", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    const paymentId = authorized.payments[0].id;

    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 4_000 }),
      options
    );

    await expect(
      capturePaymentForStore(
        db,
        storeId,
        paymentId,
        capturePaymentSchema.parse({ amount: 4_000, idempotencyKey: "new-key" }),
        options
      )
    ).rejects.toMatchObject({ type: "conflict" });
    expect(fake.calls.captured).toBe(1);
  });

  test("requires an explicit refund key for external providers", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    const paymentId = authorized.payments[0].id;
    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );

    await expect(
      refundPaymentForStore(
        db,
        storeId,
        paymentId,
        refundPaymentSchema.parse({ amount: 2_500 }),
        options
      )
    ).rejects.toMatchObject({ type: "invalid_data" });
    expect(fake.calls.refunded).toBe(0);
  });
});

describe("payment terminal states", () => {
  test("does not record a pending provider refund", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider({ refundStatus: "pending" });
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    const paymentId = authorized.payments[0].id;
    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );

    await expect(
      refundPaymentForStore(
        db,
        storeId,
        paymentId,
        refundPaymentSchema.parse({ amount: 2_500, idempotencyKey: "pending-refund" }),
        options
      )
    ).rejects.toMatchObject({ type: "conflict" });

    const collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refundedAmount).toBe(0);
    expect(collection.payments[0].refunds).toHaveLength(0);
    expect(fake.calls.refunded).toBe(1);
  });

  test("does not replay a webhook-recorded failed refund as success", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider({ refundStatus: "pending" });
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    const paymentId = authorized.payments[0].id;
    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );

    await expect(
      refundPaymentForStore(
        db,
        storeId,
        paymentId,
        refundPaymentSchema.parse({ amount: 2_500, idempotencyKey: "retry-failed-refund" }),
        options
      )
    ).rejects.toMatchObject({ type: "conflict" });

    // The provider later reports the attempt as failed. The audit row keeps
    // the caller's idempotency key.
    const failedObject = {
      id: "re_failed_attempt",
      object: "refund",
      status: "failed",
      failure_reason: "expired_or_canceled_card",
      amount: 2_500,
      payment_intent: "pi_authorized",
      metadata: {
        store_id: storeId,
        payment_id: paymentId,
        refund_id: "ref_failed_attempt",
        idempotency_key: "retry-failed-refund",
      },
    };
    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_failed_attempt",
      type: "refund.failed",
      data: { object: failedObject },
      raw: {
        id: "evt_failed_attempt",
        type: "refund.failed",
        data: { object: failedObject },
      },
    });

    // Retrying the same key must not look like a completed refund.
    await expect(
      refundPaymentForStore(
        db,
        storeId,
        paymentId,
        refundPaymentSchema.parse({ amount: 2_500, idempotencyKey: "retry-failed-refund" }),
        options
      )
    ).rejects.toMatchObject({ type: "conflict" });
    expect(fake.calls.refunded).toBe(1);

    const collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refundedAmount).toBe(0);
  });

  test("rejects capture after the collection is canceled", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    await db
      .update(paymentCollection)
      .set({ status: "canceled" })
      .where(eq(paymentCollection.id, collectionId));

    await expect(
      capturePaymentForStore(
        db,
        storeId,
        authorized.payments[0].id,
        capturePaymentSchema.parse({ amount: 10_000 }),
        options
      )
    ).rejects.toMatchObject({ type: "conflict" });
    expect(fake.calls.captured).toBe(0);
  });
});

test("canceling an order voids the provider authorization", async () => {
  const { db, storeId, collectionId } = await seedPaymentCollection();
  const fake = createFakeExternalProvider();
  const options = {
    resolveProvider: (providerId: string) =>
      providerId === "fake" ? fake.provider : undefined,
  };

  const awaiting = await createPaymentSessionForStore(
    db,
    storeId,
    collectionId,
    createPaymentSessionSchema.parse({ providerId: "fake" }),
    options
  );
  await authorizePaymentSessionForStore(
    db,
    storeId,
    awaiting.sessions[0].id,
    options
  );

  await db.insert(order).values({
    id: "order_cancel_test",
    storeId,
    cartId: "cart_cancel_test",
    displayId: 2,
    currencyCode: "usd",
  });
  await db
    .update(paymentCollection)
    .set({ orderId: "order_cancel_test" })
    .where(eq(paymentCollection.id, collectionId));

  await cancelOrderForStore(
    db,
    storeId,
    "order_cancel_test",
    options
  );

  expect(fake.calls.canceled).toBe(1);
  const collection = await getPaymentCollectionForStore(
    db,
    storeId,
    collectionId
  );
  expect(collection.status).toBe("canceled");
  expect(collection.authorizedAmount).toBe(0);
  expect(collection.payments[0].canceledAt).not.toBeNull();

  const [orderRow] = await db
    .select()
    .from(order)
    .where(eq(order.id, "order_cancel_test"));
  expect(orderRow.status).toBe("canceled");
});

describe("stripe webhook reconciliation", () => {
  function authorizationEvent(
    sessionId: string,
    storeId: string,
    collectionId: string,
    type = "payment_intent.amount_capturable_updated"
  ): PaymentWebhookEvent {
    const object = {
      id: "pi_webhook",
      object: "payment_intent",
      status: type === "payment_intent.succeeded" ? "succeeded" : "requires_capture",
      amount_received:
        type === "payment_intent.succeeded" ? 10_000 : 0,
      latest_charge: type === "payment_intent.succeeded" ? "ch_webhook" : null,
      metadata: {
        store_id: storeId,
        payment_collection_id: collectionId,
        payment_session_id: sessionId,
      },
    };
    return {
      id: `evt_${type}`,
      type,
      data: { object },
      raw: { id: `evt_${type}`, type, data: { object } },
    };
  }

  test("finalizes authorization once and repairs a missing capture", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const sessionId = awaiting.sessions[0].id;

    const first = await handlePaymentWebhookEvent(
      db,
      "stripe",
      authorizationEvent(sessionId, storeId, collectionId)
    );
    expect(first.processed).toBe(true);
    expect(first.duplicate).toBe(false);

    const authorized = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(authorized.authorizedAmount).toBe(10_000);
    expect(authorized.payments).toHaveLength(1);

    const duplicate = await handlePaymentWebhookEvent(
      db,
      "stripe",
      authorizationEvent(sessionId, storeId, collectionId)
    );
    expect(duplicate.duplicate).toBe(true);
    const stillAuthorized = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(stillAuthorized.payments).toHaveLength(1);
    expect(stillAuthorized.authorizedAmount).toBe(10_000);

    await handlePaymentWebhookEvent(
      db,
      "stripe",
      authorizationEvent(
        sessionId,
        storeId,
        collectionId,
        "payment_intent.succeeded"
      )
    );

    const captured = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(captured.capturedAmount).toBe(10_000);
    expect(captured.payments[0].captures).toHaveLength(1);
    expect(captured.payments[0].captures[0].reference).toBe("ch_webhook");
  });

  test("ignores late authorization webhooks for a canceled collection", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const sessionId = awaiting.sessions[0].id;
    await db
      .update(paymentCollection)
      .set({ status: "canceled" })
      .where(eq(paymentCollection.id, collectionId));

    const result = await handlePaymentWebhookEvent(
      db,
      "stripe",
      authorizationEvent(sessionId, storeId, collectionId)
    );
    expect(result.processed).toBe(true);

    const collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.status).toBe("canceled");
    expect(collection.authorizedAmount).toBe(0);
    expect(collection.payments).toHaveLength(0);
  });

  test("surfaces trigger aborts and leaves the event unprocessed", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const sessionId = awaiting.sessions[0].id;

    // Shrink the collection below the already-created session amount so the
    // payment insert hits payment_amount_exceeded (a trigger abort, not a
    // unique violation). The handler must not swallow it.
    await db
      .update(paymentCollection)
      .set({ amount: 5_000 })
      .where(eq(paymentCollection.id, collectionId));

    await expect(
      handlePaymentWebhookEvent(
        db,
        "stripe",
        authorizationEvent(sessionId, storeId, collectionId)
      )
    ).rejects.toThrow(/payment_amount_exceeded/);

    const events = await db.select().from(paymentWebhookEvent);
    expect(events).toHaveLength(1);
    expect(events[0].processedAt).toBeNull();
  });

  test("repairs a refund that the API did not record", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const sessionId = awaiting.sessions[0].id;
    await handlePaymentWebhookEvent(
      db,
      "stripe",
      authorizationEvent(
        sessionId,
        storeId,
        collectionId,
        "payment_intent.succeeded"
      )
    );
    const captured = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    const paymentId = captured.payments[0].id;

    const object = {
      id: "re_webhook",
      object: "refund",
      status: "succeeded",
      amount: 2_500,
      payment_intent: "pi_webhook",
      metadata: {
        store_id: storeId,
        payment_id: paymentId,
        refund_id: "ref_webhook",
        idempotency_key: "refund:webhook:1",
      },
    };
    const event: PaymentWebhookEvent = {
      id: "evt_refund_created",
      type: "refund.created",
      data: { object },
      raw: { id: "evt_refund_created", type: "refund.created", data: { object } },
    };

    await handlePaymentWebhookEvent(db, "stripe", event);
    const refunded = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(refunded.refundedAmount).toBe(2_500);
    expect(refunded.payments[0].refunds).toHaveLength(1);
    expect(refunded.payments[0].refunds[0].id).toBe("ref_webhook");
    expect(refunded.payments[0].refunds[0].reference).toBe("re_webhook");

    await handlePaymentWebhookEvent(db, "stripe", {
      ...event,
      id: "evt_refund_updated",
      type: "refund.updated",
    });
    const stillRefunded = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(stillRefunded.refundedAmount).toBe(2_500);
    expect(stillRefunded.payments[0].refunds).toHaveLength(1);
  });

  test("reverses a succeeded refund when the provider later fails it", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    const paymentId = authorized.payments[0].id;
    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );

    await db.batch([
      db.insert(order).values({
        id: "order_refund_fail",
        storeId,
        cartId: "cart_refund_fail",
        displayId: 1,
        currencyCode: "usd",
      }),
      db.insert(orderReturn).values({
        id: "ret_refund_fail",
        storeId,
        orderId: "order_refund_fail",
        status: "received",
      }),
    ] as never);

    const object = {
      id: "re_refund_fail",
      object: "refund",
      status: "succeeded",
      amount: 2_500,
      payment_intent: "pi_authorized",
      metadata: {
        store_id: storeId,
        payment_id: paymentId,
        refund_id: "ref_refund_fail",
        idempotency_key: "return:ret_refund_fail",
        return_id: "ret_refund_fail",
      },
    };
    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_refund_fail_succeeded",
      type: "refund.created",
      data: { object },
      raw: {
        id: "evt_refund_fail_succeeded",
        type: "refund.created",
        data: { object },
      },
    });

    let collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refundedAmount).toBe(2_500);
    let [returnRow] = await db
      .select()
      .from(orderReturn)
      .where(eq(orderReturn.id, "ret_refund_fail"));
    expect(returnRow.refundAmount).toBe(2_500);
    expect(returnRow.refundedAt).not.toBeNull();

    const failedObject = {
      ...object,
      status: "failed",
      failure_reason: "expired_or_canceled_card",
    };
    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_refund_fail_failed",
      type: "refund.updated",
      data: { object: failedObject },
      raw: {
        id: "evt_refund_fail_failed",
        type: "refund.updated",
        data: { object: failedObject },
      },
    });

    collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refundedAmount).toBe(0);
    expect(collection.payments[0].refunds[0].status).toBe("failed");
    expect(collection.payments[0].refunds[0].error).toBe(
      "expired_or_canceled_card"
    );
    [returnRow] = await db
      .select()
      .from(orderReturn)
      .where(eq(orderReturn.id, "ret_refund_fail"));
    expect(returnRow.refundAmount).toBe(0);
    expect(returnRow.refundedAt).toBeNull();

    const reversalEvents = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.eventType, "payment.refund_reversed"));
    expect(reversalEvents).toHaveLength(1);

    // A duplicate failure event with another delivery id is a no-op.
    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_refund_fail_failed_retry",
      type: "refund.failed",
      data: { object: failedObject },
      raw: {
        id: "evt_refund_fail_failed_retry",
        type: "refund.failed",
        data: { object: failedObject },
      },
    });
    collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refundedAmount).toBe(0);
    expect(collection.payments[0].refunds).toHaveLength(1);

    // The failed audit row no longer consumes the refundable balance.
    const afterFailure = await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({ amount: 10_000, idempotencyKey: "refund-after-failure" }),
      options
    );
    expect(afterFailure.refundedAmount).toBe(10_000);
    expect(afterFailure.payments[0].refunds).toHaveLength(2);
  });

  test("keeps manual refunds when a payment refund is reversed", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    const paymentId = authorized.payments[0].id;
    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );

    // A 5,000 refund outside the payment table: only the counters record it.
    await db.batch([
      db.insert(order).values({
        id: "order_manual_refund",
        storeId,
        cartId: "cart_manual_refund",
        displayId: 1,
        currencyCode: "usd",
      }),
      db.insert(orderReturn).values({
        id: "ret_manual_refund",
        storeId,
        orderId: "order_manual_refund",
        status: "received",
        refundAmount: 5_000,
        manualRefundAmount: 5_000,
        refundedAt: new Date(),
      }),
    ] as never);

    const object = {
      id: "re_manual_refund",
      object: "refund",
      status: "succeeded",
      amount: 2_500,
      payment_intent: "pi_authorized",
      metadata: {
        store_id: storeId,
        payment_id: paymentId,
        refund_id: "ref_manual_refund",
        return_id: "ret_manual_refund",
      },
    };
    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_manual_refund_succeeded",
      type: "refund.created",
      data: { object },
      raw: {
        id: "evt_manual_refund_succeeded",
        type: "refund.created",
        data: { object },
      },
    });

    let [returnRow] = await db
      .select()
      .from(orderReturn)
      .where(eq(orderReturn.id, "ret_manual_refund"));
    expect(returnRow.refundAmount).toBe(7_500);

    const failedObject = { ...object, status: "failed" };
    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_manual_refund_failed",
      type: "refund.updated",
      data: { object: failedObject },
      raw: {
        id: "evt_manual_refund_failed",
        type: "refund.updated",
        data: { object: failedObject },
      },
    });

    [returnRow] = await db
      .select()
      .from(orderReturn)
      .where(eq(orderReturn.id, "ret_manual_refund"));
    expect(returnRow.refundAmount).toBe(5_000);
    expect(returnRow.refundedAt).not.toBeNull();
  });

  test("restores counters when a failed refund later succeeds", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    const paymentId = authorized.payments[0].id;
    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );

    const failedObject = {
      id: "re_retry",
      object: "refund",
      status: "failed",
      amount: 1_500,
      payment_intent: "pi_authorized",
      metadata: {
        store_id: storeId,
        payment_id: paymentId,
        refund_id: "ref_retry",
      },
    };
    const succeededObject = { ...failedObject, status: "succeeded" };

    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_refund_retry_failed",
      type: "refund.failed",
      data: { object: failedObject },
      raw: {
        id: "evt_refund_retry_failed",
        type: "refund.failed",
        data: { object: failedObject },
      },
    });

    let collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refundedAmount).toBe(0);
    expect(collection.payments[0].refunds[0].status).toBe("failed");

    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_refund_retry_succeeded",
      type: "refund.updated",
      data: { object: succeededObject },
      raw: {
        id: "evt_refund_retry_succeeded",
        type: "refund.updated",
        data: { object: succeededObject },
      },
    });

    collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refundedAmount).toBe(1_500);
    expect(collection.payments[0].refunds[0].status).toBe("succeeded");
    expect(collection.payments[0].refunds[0].error).toBeNull();
  });

  test("ignores a late success that would exceed the captured amount", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    const paymentId = authorized.payments[0].id;
    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );

    const refundObject = (id: string) => ({
      id,
      object: "refund",
      status: "succeeded",
      amount: 6_000,
      payment_intent: "pi_authorized",
      metadata: {
        store_id: storeId,
        payment_id: paymentId,
        refund_id: id.replace("re_", "ref_"),
      },
    });

    const send = async (
      eventId: string,
      type: string,
      object: Metadata
    ) => {
      await handlePaymentWebhookEvent(db, "stripe", {
        id: eventId,
        type,
        data: { object },
        raw: { id: eventId, type, data: { object } },
      });
    };

    const first = refundObject("re_first");
    await send("evt_first_succeeded", "refund.created", first);
    await send("evt_first_failed", "refund.updated", {
      ...first,
      status: "failed",
    });

    // Another refund now consumes the whole captured amount.
    await send("evt_second_succeeded", "refund.created", refundObject("re_second"));

    // A late success for the reversed refund cannot be recorded. The trigger
    // aborts the batch; the handler acknowledges the event without retrying
    // forever and without corrupting the counters.
    await send("evt_first_late_success", "refund.updated", first);

    const collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refundedAmount).toBe(6_000);
    expect(
      collection.payments[0].refunds.map((row) => row.status).sort()
    ).toEqual(["failed", "succeeded"]);

    const [lateEvent] = await db
      .select()
      .from(paymentWebhookEvent)
      .where(eq(paymentWebhookEvent.eventId, "evt_first_late_success"));
    expect(lateEvent.processedAt).not.toBeNull();
  });

  test("retries a refund that arrives before its capture instead of dropping it", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    const paymentId = authorized.payments[0].id;

    // The payment is authorized but the capture has not been recorded yet.
    const object = {
      id: "re_early",
      object: "refund",
      status: "succeeded",
      amount: 2_500,
      payment_intent: "pi_authorized",
      metadata: {
        store_id: storeId,
        payment_id: paymentId,
        refund_id: "ref_early",
        idempotency_key: "early:1",
      },
    };
    const event: PaymentWebhookEvent = {
      id: "evt_refund_early",
      type: "refund.updated",
      data: { object },
      raw: {
        id: "evt_refund_early",
        type: "refund.updated",
        data: { object },
      },
    };

    // Stripe does not guarantee ordering: the refund arrived first. The
    // handler must reject so the provider retries, not acknowledge and lose
    // the refund permanently.
    await expect(
      handlePaymentWebhookEvent(db, "stripe", event)
    ).rejects.toThrow(/not recorded yet/i);

    const [unprocessed] = await db
      .select()
      .from(paymentWebhookEvent)
      .where(eq(paymentWebhookEvent.eventId, "evt_refund_early"));
    expect(unprocessed.processedAt).toBeNull();
    expect(
      (await getPaymentCollectionForStore(db, storeId, collectionId))
        .refundedAmount
    ).toBe(0);

    // The capture is recorded, then the provider retries the same event id.
    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );
    const retried = await handlePaymentWebhookEvent(
      db,
      "stripe",
      event
    );
    expect(retried.processed).toBe(true);
    expect(retried.duplicate).toBe(false);

    const collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refundedAmount).toBe(2_500);
    expect(collection.payments[0].refunds).toHaveLength(1);
  });

  test("resolves a dashboard refund from the provider intent id", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    await capturePaymentForStore(
      db,
      storeId,
      authorized.payments[0].id,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );

    const object = {
      id: "re_dashboard",
      object: "refund",
      status: "succeeded",
      amount: 1_000,
      payment_intent: "pi_authorized",
      metadata: {},
    };
    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_refund_dashboard",
      type: "refund.created",
      data: { object },
      raw: {
        id: "evt_refund_dashboard",
        type: "refund.created",
        data: { object },
      },
    });

    const collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refundedAmount).toBe(1_000);
    expect(collection.payments[0].refunds).toHaveLength(1);
    expect(collection.payments[0].refunds[0].reference).toBe("re_dashboard");

    // The dashboard refund has no metadata refund id; the emitted event must
    // still reference the local row that was just created.
    const refundEvents = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.eventType, "payment.refunded"));
    expect(refundEvents).toHaveLength(1);
    const payload = refundEvents[0].payload as { refund_id?: string | null };
    expect(payload.refund_id).toBe(collection.payments[0].refunds[0].id);
  });

  test("repairs return bookkeeping and replays the API retry", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    const paymentId = authorized.payments[0].id;
    await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      capturePaymentSchema.parse({ amount: 10_000 }),
      options
    );

    await db.batch([
      db.insert(order).values({
        id: "order_test",
        storeId,
        cartId: "cart_test",
        displayId: 1,
        currencyCode: "usd",
      }),
      db.insert(orderReturn).values({
        id: "ret_test",
        storeId,
        orderId: "order_test",
        status: "received",
      }),
    ] as never);

    const object = {
      id: "re_return",
      object: "refund",
      status: "succeeded",
      amount: 2_500,
      payment_intent: "pi_authorized",
      metadata: {
        store_id: storeId,
        payment_id: paymentId,
        refund_id: "ref_return",
        idempotency_key: "return:ret_test",
        return_id: "ret_test",
      },
    };
    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_refund_return",
      type: "refund.created",
      data: { object },
      raw: { id: "evt_refund_return", type: "refund.created", data: { object } },
    });

    const [returnRow] = await db
      .select()
      .from(orderReturn)
      .where(eq(orderReturn.id, "ret_test"));
    expect(returnRow.refundAmount).toBe(2_500);
    expect(returnRow.refundedAt).not.toBeNull();

    const replay = await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({ amount: 2_500, idempotencyKey: "return:ret_test" }),
      options
    );
    expect(fake.calls.refunded).toBe(0);
    expect(replay.refundedAmount).toBe(2_500);
    expect(replay.payments[0].refunds).toHaveLength(1);

    const [stillReturn] = await db
      .select()
      .from(orderReturn)
      .where(eq(orderReturn.id, "ret_test"));
    expect(stillReturn.refundAmount).toBe(2_500);
  });
});

describe("checkout payment gate", () => {
  async function openCart() {
    const seeded = await seedPricedVariant();
    const cart = await createCartForStore(seeded.db, seeded.storeId, [], {
      regionId: seeded.regionId,
      currencyCode: "usd",
      email: "buyer@example.com",
    });
    await updateCartForStore(seeded.db, seeded.storeId, cart.id, {
      shippingAddress: {
        address1: "1 Test Street",
        city: "Testville",
        countryCode: "US",
      },
    });
    await addCartShippingMethod(
      seeded.db,
      seeded.storeId,
      cart.id,
      { name: "Standard", amount: 0, isTaxInclusive: false }
    );
    const added = await addLineItemToCart(
      seeded.db,
      seeded.storeId,
      cart.id,
      { variantId: seeded.variantId, quantity: 1 }
    );
    return { ...seeded, cart, lineId: added.items[0].id };
  }

  test("refuses to create an order for an unpaid cart", async () => {
    const { db, storeId, cart } = await openCart();
    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const orders = await db.select().from(order);
    expect(orders).toHaveLength(0);
  });

  test("refuses a cart whose collection exists but is only awaiting payment", async () => {
    const { db, storeId, cart } = await openCart();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };
    const collection = await createPaymentCollectionForStore(
      db,
      storeId,
      createPaymentCollectionSchema.parse({ cartId: cart.id }),
      options
    );
    await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );

    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
        ...options,
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("creates the order once the session is authorized", async () => {
    const { db, storeId, cart } = await openCart();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };
    const collection = await createPaymentCollectionForStore(
      db,
      storeId,
      createPaymentCollectionSchema.parse({ cartId: cart.id }),
      options
    );
    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );

    const completed = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
      ...options,
    });
    expect(completed.total).toBe(4_000);
    expect(completed.paymentStatus).toBe("authorized");

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.id, collection.id));
    expect(collectionRow.orderId).toBe(completed.id);
  });

  test("allows a zero-total cart without payment", async () => {
    const { db, storeId, cart, lineId } = await openCart();
    // A fully discounted line: no payment collection is created for it.
    await db
      .update(cartLineItem)
      .set({ unitPrice: 0 })
      .where(eq(cartLineItem.id, lineId));

    const completed = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(completed.total).toBe(0);
    expect(completed.paymentStatus).toBe("not_paid");
  });

  test("reloading after authorization reports the funded collection instead of allowing a second session", async () => {
    const { db, storeId, cart } = await openCart();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };
    const collection = await createPaymentCollectionForStore(
      db,
      storeId,
      createPaymentCollectionSchema.parse({ cartId: cart.id }),
      options
    );
    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );

    // This is what the storefront does on reload: refresh the collection and
    // read authorized_amount rather than creating another session.
    const refreshed = await createPaymentCollectionForStore(
      db,
      storeId,
      createPaymentCollectionSchema.parse({ cartId: cart.id }),
      options
    );
    expect(refreshed.amount).toBe(4_000);
    expect(refreshed.status).toBe("authorized");
    expect(refreshed.authorizedAmount).toBe(refreshed.amount);

    await expect(
      createPaymentSessionForStore(
        db,
        storeId,
        collection.id,
        createPaymentSessionSchema.parse({ providerId: "fake" }),
        options
      )
    ).rejects.toMatchObject({ type: "conflict" });

    const completed = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
      ...options,
    });
    expect(completed.paymentStatus).toBe("authorized");
  });

  test("rejects an explicitly canceled collection", async () => {
    const { db, storeId, cart } = await openCart();
    const collection = await createPaymentCollectionForStore(
      db,
      storeId,
      createPaymentCollectionSchema.parse({ cartId: cart.id })
    );
    await db
      .update(paymentCollection)
      .set({ status: "canceled" })
      .where(eq(paymentCollection.id, collection.id));

    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });
});

describe("payment collection amount changes", () => {
  test("cancels an active session when a refreshed cart total changes", async () => {
    const { db, storeId, regionId, variantId } = await seedPricedVariant();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const cart = await createCartForStore(db, storeId, [], {
      regionId: regionId,
      currencyCode: "usd",
      email: "buyer@example.com",
    });
    const added = await addLineItemToCart(db, storeId, cart.id, {
      variantId: variantId,
      quantity: 1,
    });

    const collection = await createPaymentCollectionForStore(
      db,
      storeId,
      createPaymentCollectionSchema.parse({ cartId: cart.id }),
      options
    );
    expect(collection.amount).toBe(4_000);

    const withSession = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    expect(withSession.sessions[0].status).toBe("pending_authorization");

    await updateCartLineItem(db, storeId, cart.id, added.items[0].id, {
      quantity: 2,
    });

    const refreshed = await createPaymentCollectionForStore(
      db,
      storeId,
      createPaymentCollectionSchema.parse({ cartId: cart.id }),
      options
    );
    expect(refreshed.amount).toBe(8_000);
    expect(fake.calls.canceled).toBe(1);

    const sessionRows = await db
      .select()
      .from(paymentSession)
      .where(eq(paymentSession.paymentCollectionId, collection.id));
    expect(sessionRows).toHaveLength(1);
    expect(sessionRows[0].status).toBe("canceled");

    // The old active-session unique index no longer blocks a fresh intent for
    // the new amount.
    const recreated = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    expect(recreated.sessions).toHaveLength(2);
    expect(recreated.sessions[1].amount).toBe(8_000);
  });

  test("requires the remainder to be paid when the cart grows after authorization", async () => {
    const { db, storeId, regionId, variantId } = await seedPricedVariant();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    const cart = await createCartForStore(db, storeId, [], {
      regionId: regionId,
      currencyCode: "usd",
      email: "buyer@example.com",
    });
    await updateCartForStore(db, storeId, cart.id, {
      shippingAddress: {
        address1: "1 Test Street",
        city: "Testville",
        countryCode: "US",
      },
    });
    await addCartShippingMethod(db, storeId, cart.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    const added = await addLineItemToCart(db, storeId, cart.id, {
      variantId: variantId,
      quantity: 1,
    });

    const collection = await createPaymentCollectionForStore(
      db,
      storeId,
      createPaymentCollectionSchema.parse({ cartId: cart.id }),
      options
    );
    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    expect(fake.calls.created).toBe(1);
    await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );

    // The cart grows after the 4,000 authorization; checkout must refuse
    // until the 4,000 remainder is paid.
    await updateCartLineItem(db, storeId, cart.id, added.items[0].id, {
      quantity: 2,
    });
    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
        ...options,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    // Refreshing the collection raises it to the new total, then a second
    // session covers only the outstanding amount.
    const refreshed = await createPaymentCollectionForStore(
      db,
      storeId,
      createPaymentCollectionSchema.parse({ cartId: cart.id }),
      options
    );
    expect(refreshed.amount).toBe(8_000);
    expect(refreshed.authorizedAmount).toBe(4_000);
    const remainder = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    expect(remainder.sessions.at(-1)!.amount).toBe(4_000);
    await authorizePaymentSessionForStore(
      db,
      storeId,
      remainder.sessions.at(-1)!.id,
      options
    );

    const completed = await completeCartForStore(
      db,
      storeId,
      cart.id,
      {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
        ...options,
      }
    );
    expect(completed.total).toBe(8_000);
    expect(completed.paymentStatus).toBe("authorized");

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.id, collection.id));
    expect(collectionRow.amount).toBe(8_000);
    expect(collectionRow.authorizedAmount).toBe(8_000);
    expect(collectionRow.orderId).toBe(completed.id);
  });
});

describe("declined payment retries", () => {
  function fakeWithSession(sessionId: string, intentId: string) {
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };
    return { fake, options, sessionId, intentId };
  }

  test("a declined attempt leaves the session usable and a later authorization succeeds", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? createFakeExternalProvider().provider : undefined,
    };
    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const session = awaiting.sessions[0];
    const intentId = session.data.payment_intent_id as string;

    // Stripe keeps the same intent in requires_payment_method after a
    // decline, so the session must not be poisoned.
    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_declined",
      type: "payment_intent.payment_failed",
      data: {
        object: {
          id: intentId,
          object: "payment_intent",
          status: "requires_payment_method",
          metadata: {
            store_id: storeId,
            payment_collection_id: collectionId,
            payment_session_id: session.id,
          },
        },
      },
      raw: { id: "evt_declined", type: "payment_intent.payment_failed" },
    });

    const [afterDecline] = await db
      .select({ status: paymentSession.status })
      .from(paymentSession)
      .where(eq(paymentSession.id, session.id));
    expect(afterDecline.status).toBe("pending_authorization");

    // The buyer retries with a good card on the same intent.
    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_authorized_after_decline",
      type: "payment_intent.amount_capturable_updated",
      data: {
        object: {
          id: intentId,
          object: "payment_intent",
          status: "requires_capture",
          amount_received: 0,
          latest_charge: "ch_retry",
          metadata: {
            store_id: storeId,
            payment_collection_id: collectionId,
            payment_session_id: session.id,
          },
        },
      },
      raw: {
        id: "evt_authorized_after_decline",
        type: "payment_intent.amount_capturable_updated",
      },
    });

    const collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.status).toBe("authorized");
    expect(collection.authorizedAmount).toBe(10_000);
    expect(collection.payments).toHaveLength(1);
  });

  test("a provider-side partial capture is booked at the captured amount", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection(10_000);
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake"
          ? createFakeExternalProvider().provider
          : undefined,
    };
    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    const session = awaiting.sessions[0];
    const intentId = session.data.payment_intent_id as string;

    await handlePaymentWebhookEvent(db, "stripe", {
      id: "evt_partial_capture",
      type: "payment_intent.succeeded",
      data: {
        object: {
          id: intentId,
          object: "payment_intent",
          status: "succeeded",
          amount_received: 6_000,
          latest_charge: "ch_partial",
          metadata: {
            store_id: storeId,
            payment_collection_id: collectionId,
            payment_session_id: session.id,
          },
        },
      },
      raw: { id: "evt_partial_capture", type: "payment_intent.succeeded" },
    });

    const collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.capturedAmount).toBe(6_000);
    const [paymentRow] = collection.payments;
    expect(paymentRow.captures[0].amount).toBe(6_000);
    // Only 6,000 was actually taken, so a refund cannot exceed it.
    await expect(
      refundPaymentForStore(
        db,
        storeId,
        paymentRow.id,
        refundPaymentSchema.parse({ amount: 7_000, idempotencyKey: "over-refund" }),
        options
      )
    ).rejects.toMatchObject({ type: "invalid_data" });
  });
});

describe("checkout retries and capture caps", () => {
  async function openAuthorizedCart() {
    const seeded = await seedPricedVariant();
    const { db, storeId, regionId, variantId } = seeded;
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };
    const cart = await createCartForStore(db, storeId, [], {
      regionId: regionId,
      currencyCode: "usd",
      email: "guest@example.com",
    });
    await updateCartForStore(db, storeId, cart.id, {
      shippingAddress: {
        address1: "1 Test Street",
        city: "Testville",
        countryCode: "US",
      },
    });
    await addCartShippingMethod(db, storeId, cart.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });
    await addLineItemToCart(db, storeId, cart.id, {
      variantId: variantId,
      quantity: 1,
    });
    const collection = await createPaymentCollectionForStore(
      db,
      storeId,
      createPaymentCollectionSchema.parse({ cartId: cart.id }),
      options
    );
    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );
    await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id,
      options
    );
    return { ...seeded, cart, options };
  }

  test("a retried completion still returns the guest token", async () => {
    const { db, storeId, cart, options } = await openAuthorizedCart();

    const first = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
      ...options,
    });
    expect(first.guestToken).toMatch(/^gt_/);

    // The response was lost; the buyer retries the same request.
    const retry = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
      ...options,
    });
    expect(retry.id).toBe(first.id);
    expect(retry.guestToken).toBe(first.guestToken);
  });

  test("capture is capped by the order total after the cart shrinks", async () => {
    const { db, storeId, cart, options, variantId } =
      await openAuthorizedCart();

    // The order is created at the authorized 4,000 total.
    const completed = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
      ...options,
    });
    expect(completed.total).toBe(4_000);

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.cartId, cart.id));
    const payments = (
      await getPaymentCollectionForStore(db, storeId, collectionRow.id)
    ).payments;
    expect(payments).toHaveLength(1);

    // A capture larger than the order total is rejected even though the
    // authorization covers it.
    await expect(
      capturePaymentForStore(
        db,
        storeId,
        payments[0].id,
        capturePaymentSchema.parse({ amount: 5_000, idempotencyKey: "over-capture" }),
        options
      )
    ).rejects.toMatchObject({ type: "invalid_data" });

    // The full order total is still capturable.
    const captured = await capturePaymentForStore(
      db,
      storeId,
      payments[0].id,
      capturePaymentSchema.parse({ amount: 4_000, idempotencyKey: "exact-capture" }),
      options
    );
    expect(captured.capturedAmount).toBe(4_000);
    void variantId;
  });
});

describe("stuck payment sessions", () => {
  test("a session that never received provider data does not block a replacement", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const fake = createFakeExternalProvider();
    const options = {
      resolveProvider: (providerId: string) =>
        providerId === "fake" ? fake.provider : undefined,
    };

    // Simulate a crash between the provider creating the intent and the D1
    // write that stores its client secret.
    const { paymentSession: sessionTable } = await import(
      "../../packages/commerce-core/src/index.ts"
    );
    await db.insert(sessionTable).values({
      id: "pses_stuck",
      storeId,
      paymentCollectionId: collectionId,
      currencyCode: "usd",
      amount: 10_000,
      providerId: "fake",
      data: null,
      status: "pending",
    } as never);

    const created = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      createPaymentSessionSchema.parse({ providerId: "fake" }),
      options
    );

    expect(created.sessions).toHaveLength(2);
    const stuck = created.sessions.find((row) => row.id === "pses_stuck");
    expect(stuck?.status).toBe("error");
    const active = created.sessions.find((row) => row.id !== "pses_stuck");
    expect(active?.data.client_secret).toBe("secret_1");
  });
});
