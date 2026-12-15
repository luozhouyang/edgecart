import { beforeEach, expect, test } from "vitest";
import { eq } from "drizzle-orm";

import {
  authorizePaymentSessionForStore,
  cancelOrderForStore,
  createPaymentSessionForStore,
  order,
  payment,
  paymentCollection,
  paymentSession,
  type CommerceDatabase,
  type PaymentCancelProviderContext,
  type PaymentProvider,
} from "../../packages/commerce/src/index.ts";
import { createPaymentSessionSchema } from "../../packages/api-schemas/src/index.ts";
import { createStripePaymentProvider } from "../../apps/edgecart/src/server/payment-providers/stripe.ts";
import {
  createFakeExternalProvider,
  resetDatabase,
  seedPaymentCollection,
} from "./helpers";

beforeEach(async () => {
  await resetDatabase();
});

function createCancelRecordingProvider(
  options: { failFirst?: boolean } = {}
) {
  const fake = createFakeExternalProvider();
  const cancelCalls: PaymentCancelProviderContext[] = [];
  let failNext = options.failFirst ?? false;
  const provider: PaymentProvider = {
    ...fake.provider,
    async cancelAuthorization(context) {
      cancelCalls.push(context);
      fake.calls.canceled += 1;
      if (failNext) {
        failNext = false;
        throw new Error("provider timeout");
      }
    },
  };
  return { calls: fake.calls, cancelCalls, provider };
}

async function seedExternalAuthorization(provider: PaymentProvider) {
  const { db, storeId, collectionId } = await seedPaymentCollection();
  const options = {
    resolveProvider: (providerId: string) =>
      providerId === provider.id ? provider : undefined,
  };
  const awaiting = await createPaymentSessionForStore(
    db,
    storeId,
    collectionId,
    createPaymentSessionSchema.parse({ providerId: provider.id }),
    options
  );
  const sessionId = awaiting.sessions[0]!.id;
  const authorized = await authorizePaymentSessionForStore(
    db,
    storeId,
    sessionId,
    options
  );
  const orderId = "order_cancel_idempotency";
  await db.insert(order).values({
    id: orderId,
    storeId,
    cartId: "cart_cancel_idempotency",
    displayId: 2,
    currencyCode: "usd",
  });
  await db
    .update(paymentCollection)
    .set({ orderId })
    .where(eq(paymentCollection.id, collectionId));

  return {
    db,
    storeId,
    collectionId,
    orderId,
    paymentId: authorized.payments[0]!.id,
    sessionId,
    options,
  };
}

async function simulateStaleCancelClaim(
  db: CommerceDatabase,
  orderId: string,
  canceledAt: Date
): Promise<void> {
  await db
    .update(order)
    .set({
      status: "canceled",
      canceledAt,
      updatedAt: canceledAt,
    })
    .where(eq(order.id, orderId));
}

test("resumed cancellation sends the same idempotency key after a provider failure", async () => {
  const recorder = createCancelRecordingProvider({ failFirst: true });
  const seeded = await seedExternalAuthorization(recorder.provider);
  const staleAt = new Date(Date.now() - 61_000);
  await simulateStaleCancelClaim(seeded.db, seeded.orderId, staleAt);

  await expect(
    cancelOrderForStore(
      seeded.db,
      seeded.storeId,
      seeded.orderId,
      seeded.options
    )
  ).rejects.toThrow("provider timeout");

  expect(recorder.cancelCalls).toHaveLength(1);
  const firstCall = recorder.cancelCalls[0]!;
  const expectedKey = `order-cancel:${seeded.storeId}:${seeded.orderId}:${staleAt.getTime()}:payment:${seeded.paymentId}`;
  expect(firstCall.idempotencyKey).toBe(expectedKey);
  expect(firstCall.metadata).toMatchObject({
    reason: "order_cancel",
    store_id: seeded.storeId,
    order_id: seeded.orderId,
    payment_collection_id: seeded.collectionId,
    payment_id: seeded.paymentId,
    cancellation_epoch: staleAt.getTime(),
  });

  // The failed resumed attempt still owns the order; expire its lease while
  // keeping canceledAt (the cancellation epoch) unchanged.
  await seeded.db
    .update(order)
    .set({ updatedAt: new Date(Date.now() - 61_000) })
    .where(eq(order.id, seeded.orderId));

  const finalized = await cancelOrderForStore(
    seeded.db,
    seeded.storeId,
    seeded.orderId,
    seeded.options
  );
  expect(finalized.status).toBe("canceled");
  expect(finalized.fulfillmentStatus).toBe("canceled");
  expect(recorder.cancelCalls).toHaveLength(2);
  expect(recorder.cancelCalls[1]!.idempotencyKey).toBe(expectedKey);

  const [paymentRow] = await seeded.db
    .select()
    .from(payment)
    .where(eq(payment.id, seeded.paymentId));
  expect(paymentRow?.canceledAt).not.toBeNull();
  expect(paymentRow?.metadata?.edgecartProviderCancel).toMatchObject({
    completed: true,
    idempotencyKey: expectedKey,
  });
});

test("a crash after provider success skips the repeated provider cancel on resume", async () => {
  const recorder = createCancelRecordingProvider();
  const seeded = await seedExternalAuthorization(recorder.provider);
  const staleAt = new Date(Date.now() - 61_000);
  await simulateStaleCancelClaim(seeded.db, seeded.orderId, staleAt);

  // Simulate the worker dying after the provider void and its local success
  // marker persisted, but before the atomic finalization batch ran.
  let batchFailed = false;
  const crashDb = new Proxy(seeded.db, {
    get(target, prop, receiver) {
      if (prop === "batch" && !batchFailed) {
        return async () => {
          batchFailed = true;
          throw new Error("worker crashed before final batch");
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as CommerceDatabase;

  await expect(
    cancelOrderForStore(crashDb, seeded.storeId, seeded.orderId, seeded.options)
  ).rejects.toThrow("worker crashed before final batch");
  expect(recorder.cancelCalls).toHaveLength(1);
  const key = recorder.cancelCalls[0]!.idempotencyKey;

  const [afterCrashRow] = await seeded.db
    .select()
    .from(order)
    .where(eq(order.id, seeded.orderId));
  expect(afterCrashRow?.status).toBe("canceled");
  expect(afterCrashRow?.fulfillmentStatus).not.toBe("canceled");

  const [paymentRow] = await seeded.db
    .select()
    .from(payment)
    .where(eq(payment.id, seeded.paymentId));
  expect(paymentRow?.canceledAt).toBeNull();
  expect(paymentRow?.metadata?.edgecartProviderCancel).toMatchObject({
    completed: true,
    idempotencyKey: key,
  });

  await seeded.db
    .update(order)
    .set({ updatedAt: new Date(Date.now() - 61_000) })
    .where(eq(order.id, seeded.orderId));

  const finalized = await cancelOrderForStore(
    seeded.db,
    seeded.storeId,
    seeded.orderId,
    seeded.options
  );
  expect(finalized.status).toBe("canceled");
  expect(finalized.fulfillmentStatus).toBe("canceled");
  expect(recorder.cancelCalls).toHaveLength(1);
  expect(recorder.calls.canceled).toBe(1);

  const [finalizedPayment] = await seeded.db
    .select()
    .from(payment)
    .where(eq(payment.id, seeded.paymentId));
  expect(finalizedPayment?.canceledAt).not.toBeNull();
  const [collectionRow] = await seeded.db
    .select()
    .from(paymentCollection)
    .where(eq(paymentCollection.id, seeded.collectionId));
  expect(collectionRow?.status).toBe("canceled");
  expect(collectionRow?.authorizedAmount).toBe(0);
});

test("a crash after a session provider cancel skips the repeated call on resume", async () => {
  const recorder = createCancelRecordingProvider();
  const { db, storeId, collectionId } = await seedPaymentCollection();
  const options = {
    resolveProvider: (providerId: string) =>
      providerId === recorder.provider.id ? recorder.provider : undefined,
  };
  const awaiting = await createPaymentSessionForStore(
    db,
    storeId,
    collectionId,
    createPaymentSessionSchema.parse({ providerId: recorder.provider.id }),
    options
  );
  const sessionId = awaiting.sessions[0]!.id;
  const orderId = "order_cancel_session_idempotency";
  await db.insert(order).values({
    id: orderId,
    storeId,
    cartId: "cart_cancel_session_idempotency",
    displayId: 4,
    currencyCode: "usd",
  });
  await db
    .update(paymentCollection)
    .set({ orderId })
    .where(eq(paymentCollection.id, collectionId));

  const staleAt = new Date(Date.now() - 61_000);
  await simulateStaleCancelClaim(db, orderId, staleAt);

  let batchFailed = false;
  const crashDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "batch" && !batchFailed) {
        return async () => {
          batchFailed = true;
          throw new Error("worker crashed before final batch");
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as CommerceDatabase;

  await expect(
    cancelOrderForStore(crashDb, storeId, orderId, options)
  ).rejects.toThrow("worker crashed before final batch");
  expect(recorder.cancelCalls).toHaveLength(1);
  expect(recorder.cancelCalls[0]!.sessionId).toBe(sessionId);
  expect(recorder.cancelCalls[0]!.paymentId).toBeNull();
  const expectedKey = `order-cancel:${storeId}:${orderId}:${staleAt.getTime()}:session:${sessionId}`;
  expect(recorder.cancelCalls[0]!.idempotencyKey).toBe(expectedKey);

  const [sessionAfterCrash] = await db
    .select()
    .from(paymentSession)
    .where(eq(paymentSession.id, sessionId));
  expect(sessionAfterCrash?.status).not.toBe("canceled");
  expect(sessionAfterCrash?.metadata?.edgecartProviderCancel).toMatchObject({
    completed: true,
    idempotencyKey: expectedKey,
  });

  await db
    .update(order)
    .set({ updatedAt: new Date(Date.now() - 61_000) })
    .where(eq(order.id, orderId));

  const finalized = await cancelOrderForStore(db, storeId, orderId, options);
  expect(finalized.fulfillmentStatus).toBe("canceled");
  expect(recorder.cancelCalls).toHaveLength(1);
  const [sessionAfterResume] = await db
    .select()
    .from(paymentSession)
    .where(eq(paymentSession.id, sessionId));
  expect(sessionAfterResume?.status).toBe("canceled");
});

test("manual provider cancellation keeps working without provider resolution", async () => {
  const { db, storeId, collectionId } = await seedPaymentCollection();
  let resolveCalls = 0;
  const options = {
    resolveProvider: () => {
      resolveCalls += 1;
      return undefined;
    },
  };
  const awaiting = await createPaymentSessionForStore(
    db,
    storeId,
    collectionId,
    createPaymentSessionSchema.parse({ providerId: "manual" }),
    options
  );
  const authorized = await authorizePaymentSessionForStore(
    db,
    storeId,
    awaiting.sessions[0]!.id,
    options
  );
  const orderId = "order_cancel_manual_idempotency";
  await db.insert(order).values({
    id: orderId,
    storeId,
    cartId: "cart_cancel_manual_idempotency",
    displayId: 3,
    currencyCode: "usd",
  });
  await db
    .update(paymentCollection)
    .set({ orderId })
    .where(eq(paymentCollection.id, collectionId));

  const finalized = await cancelOrderForStore(db, storeId, orderId, options);
  expect(finalized.status).toBe("canceled");
  expect(finalized.fulfillmentStatus).toBe("canceled");
  expect(resolveCalls).toBe(0);

  const [collectionRow] = await db
    .select()
    .from(paymentCollection)
    .where(eq(paymentCollection.id, collectionId));
  expect(collectionRow?.status).toBe("canceled");
  expect(collectionRow?.authorizedAmount).toBe(0);
  const [paymentRow] = await db
    .select()
    .from(payment)
    .where(eq(payment.id, authorized.payments[0]!.id));
  expect(paymentRow?.canceledAt).not.toBeNull();
  expect(paymentRow?.metadata?.edgecartProviderCancel).toBeUndefined();
  const [sessionRow] = await db
    .select()
    .from(paymentSession)
    .where(eq(paymentSession.id, awaiting.sessions[0]!.id));
  expect(sessionRow?.status).toBe("canceled");
});

test("stripe adapter sends the cancel idempotency key header", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{
    method: string;
    url: string;
    idempotencyKey: string | null;
  }> = [];

  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    requests.push({
      method,
      url,
      idempotencyKey: headers.get("idempotency-key"),
    });
    if (method === "GET" && url.includes("/payment_intents/pi_cancel_idem")) {
      return new Response(
        JSON.stringify({
          id: "pi_cancel_idem",
          object: "payment_intent",
          status: "requires_capture",
          amount: 1_000,
          amount_received: 0,
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "request-id": "req_get",
          },
        }
      );
    }
    if (
      method === "POST" &&
      url.includes("/payment_intents/pi_cancel_idem/cancel")
    ) {
      return new Response(
        JSON.stringify({
          id: "pi_cancel_idem",
          object: "payment_intent",
          status: "canceled",
          amount: 1_000,
          amount_received: 0,
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "request-id": "req_cancel",
          },
        }
      );
    }
    throw new Error(`unexpected stripe request ${method} ${url}`);
  }) as typeof fetch;

  try {
    const provider = createStripePaymentProvider("sk_test_dummy");
    await provider.cancelAuthorization!({
      storeId: "str_test",
      collectionId: "paycol_test",
      paymentId: "pay_1",
      sessionId: null,
      data: { payment_intent_id: "pi_cancel_idem" },
      idempotencyKey: "order-cancel:stable-key",
      metadata: { order_id: "ord_1" },
    });
    const cancelRequests = requests.filter(
      (request) => request.method === "POST"
    );
    expect(cancelRequests).toHaveLength(1);
    expect(cancelRequests[0]!.idempotencyKey).toBe(
      "order-cancel:stable-key"
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
