import { beforeEach, describe, expect, test } from "vitest";

import { eq } from "drizzle-orm";

import {
  authorizePaymentSessionForStore,
  cancelOrderForStore,
  capturePaymentForStore,
  createPaymentSessionForStore,
  getPaymentCollectionForStore,
  handlePaymentWebhookEvent,
  order,
  orderReturn,
  paymentCollection,
  paymentWebhookEvent,
  refundPaymentForStore,
  type PaymentWebhookEvent,
} from "../../packages/commerce/src/index.ts";
import {
  createFakeExternalProvider,
  resetDatabase,
  seedPaymentCollection,
} from "./helpers";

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
      { provider_id: "manual" }
    );
    const session = awaiting.sessions[0];
    expect(session.status).toBe("pending");

    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      session.id
    );
    expect(authorized.authorized_amount).toBe(10_000);
    expect(authorized.status).toBe("authorized");
    expect(authorized.payments).toHaveLength(1);
    const paymentId = authorized.payments[0].id;

    const captured = await capturePaymentForStore(db, storeId, paymentId, {
      amount: 10_000,
      idempotency_key: "cap-1",
    });
    expect(captured.captured_amount).toBe(10_000);
    expect(captured.status).toBe("completed");
    expect(captured.payments[0].captures).toHaveLength(1);
    expect(captured.payments[0].captures[0].idempotency_key).toBe("cap-1");

    const captureReplay = await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      { amount: 10_000, idempotency_key: "cap-1" }
    );
    expect(captureReplay.captured_amount).toBe(10_000);
    expect(captureReplay.payments[0].captures).toHaveLength(1);

    const refunded = await refundPaymentForStore(db, storeId, paymentId, {
      amount: 4_000,
      idempotency_key: "ref-1",
    });
    expect(refunded.refunded_amount).toBe(4_000);
    expect(refunded.payments[0].refunds).toHaveLength(1);

    const refundReplay = await refundPaymentForStore(db, storeId, paymentId, {
      amount: 4_000,
      idempotency_key: "ref-1",
    });
    expect(refundReplay.refunded_amount).toBe(4_000);
    expect(refundReplay.payments[0].refunds).toHaveLength(1);
  });

  test("rejects a second active session for the same collection", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    await createPaymentSessionForStore(db, storeId, collectionId, {});

    await expect(
      createPaymentSessionForStore(db, storeId, collectionId, {})
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("concurrent refunds with the same key move money once", async () => {
    const { db, storeId, collectionId } = await seedPaymentCollection();
    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collectionId,
      {}
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id
    );
    const paymentId = authorized.payments[0].id;
    await capturePaymentForStore(db, storeId, paymentId, {});

    await Promise.all([
      refundPaymentForStore(db, storeId, paymentId, {
        amount: 2_500,
        idempotency_key: "ref-concurrent",
      }),
      refundPaymentForStore(db, storeId, paymentId, {
        amount: 2_500,
        idempotency_key: "ref-concurrent",
      }),
    ]);

    const collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refunded_amount).toBe(2_500);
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
      { provider_id: "fake" },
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
      { amount: 10_000 },
      options
    );
    expect(fake.calls.captured).toBe(1);
    expect(captured.payments[0].captures).toHaveLength(1);
    expect(captured.payments[0].captures[0].idempotency_key).toBe(
      `capture:${paymentId}:10000`
    );

    const captureReplay = await capturePaymentForStore(
      db,
      storeId,
      paymentId,
      { amount: 10_000 },
      options
    );
    expect(fake.calls.captured).toBe(1);
    expect(captureReplay.payments[0].captures).toHaveLength(1);

    const refunded = await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      { amount: 3_000, idempotency_key: "refund-key-1" },
      options
    );
    expect(fake.calls.refunded).toBe(1);
    expect(refunded.payments[0].refunds).toHaveLength(1);
    expect(refunded.payments[0].refunds[0].idempotency_key).toBe(
      "refund-key-1"
    );

    const refundReplay = await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      { amount: 3_000, idempotency_key: "refund-key-1" },
      options
    );
    expect(fake.calls.refunded).toBe(1);
    expect(refundReplay.payments[0].refunds).toHaveLength(1);

    const secondRefund = await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      { amount: 3_000, idempotency_key: "refund-key-2" },
      options
    );
    expect(fake.calls.refunded).toBe(2);
    expect(secondRefund.refunded_amount).toBe(6_000);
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
      { provider_id: "fake" },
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
      { amount: 4_000 },
      options
    );

    await expect(
      capturePaymentForStore(
        db,
        storeId,
        paymentId,
        { amount: 4_000, idempotency_key: "new-key" },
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
      { provider_id: "fake" },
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
      { amount: 10_000 },
      options
    );

    await expect(
      refundPaymentForStore(
        db,
        storeId,
        paymentId,
        { amount: 2_500 },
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
      { provider_id: "fake" },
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
      { amount: 10_000 },
      options
    );

    await expect(
      refundPaymentForStore(
        db,
        storeId,
        paymentId,
        { amount: 2_500, idempotency_key: "pending-refund" },
        options
      )
    ).rejects.toMatchObject({ type: "conflict" });

    const collection = await getPaymentCollectionForStore(
      db,
      storeId,
      collectionId
    );
    expect(collection.refunded_amount).toBe(0);
    expect(collection.payments[0].refunds).toHaveLength(0);
    expect(fake.calls.refunded).toBe(1);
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
      { provider_id: "fake" },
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
        { amount: 10_000 },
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
    { provider_id: "fake" },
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
  expect(collection.authorized_amount).toBe(0);
  expect(collection.payments[0].canceled_at).not.toBeNull();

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
      { provider_id: "fake" },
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
    expect(authorized.authorized_amount).toBe(10_000);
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
    expect(stillAuthorized.authorized_amount).toBe(10_000);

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
    expect(captured.captured_amount).toBe(10_000);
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
      { provider_id: "fake" },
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
    expect(collection.authorized_amount).toBe(0);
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
      { provider_id: "fake" },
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
      { provider_id: "fake" },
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
    expect(refunded.refunded_amount).toBe(2_500);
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
    expect(stillRefunded.refunded_amount).toBe(2_500);
    expect(stillRefunded.payments[0].refunds).toHaveLength(1);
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
      { provider_id: "fake" },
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
      { amount: 10_000 },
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
    expect(collection.refunded_amount).toBe(1_000);
    expect(collection.payments[0].refunds).toHaveLength(1);
    expect(collection.payments[0].refunds[0].reference).toBe("re_dashboard");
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
      { provider_id: "fake" },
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
      { amount: 10_000 },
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
      { amount: 2_500, idempotency_key: "return:ret_test" },
      options
    );
    expect(fake.calls.refunded).toBe(0);
    expect(replay.refunded_amount).toBe(2_500);
    expect(replay.payments[0].refunds).toHaveLength(1);

    const [stillReturn] = await db
      .select()
      .from(orderReturn)
      .where(eq(orderReturn.id, "ret_test"));
    expect(stillReturn.refundAmount).toBe(2_500);
  });
});
