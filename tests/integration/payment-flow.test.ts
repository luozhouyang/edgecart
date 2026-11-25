import { beforeEach, describe, expect, test } from "vitest";

import {
  authorizePaymentSessionForStore,
  capturePaymentForStore,
  createPaymentSessionForStore,
  getPaymentCollectionForStore,
  handlePaymentWebhookEvent,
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
      { amount: 3_000 },
      options
    );
    expect(fake.calls.refunded).toBe(1);
    expect(refunded.payments[0].refunds).toHaveLength(1);
    expect(refunded.payments[0].refunds[0].idempotency_key).toBe(
      `refund:${paymentId}:3000`
    );

    const refundReplay = await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      { amount: 3_000 },
      options
    );
    expect(fake.calls.refunded).toBe(1);
    expect(refundReplay.payments[0].refunds).toHaveLength(1);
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
});
