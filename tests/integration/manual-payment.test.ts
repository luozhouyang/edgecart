import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, test } from "vitest";

import { and, eq } from "drizzle-orm";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  capture,
  cart,
  CommerceError,
  createPaymentCollectionForStore,
  getOrderById,
  growPaymentCollectionToOrderTotalForStore,
  order,
  orderItem,
  orderLineItem,
  outboxEvent,
  payment,
  paymentCollection,
  paymentSession,
  recordManualPaymentForStore,
  refundPaymentForStore,
  store,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant, testDb } from "./helpers";

/**
 * Admin-collected offline payments run through the same collection counters
 * as provider captures: the admin supplies the integer minor-unit amount and
 * the order payment status follows the collection.
 */

async function seedManualOrder() {
  const seeded = await seedPricedVariant();
  const { db, storeId } = seeded;
  const cartId = "cart_manual";
  const orderId = "ord_manual";
  const lineId = "item_line_manual";

  await db.insert(cart).values({
    id: cartId,
    storeId,
    currencyCode: "usd",
  } as never);
  await db.insert(order).values({
    id: orderId,
    storeId,
    cartId,
    displayId: 1,
    currencyCode: "usd",
    email: "buyer@example.com",
    status: "completed",
  } as never);
  await db.insert(orderLineItem).values({
    id: lineId,
    storeId,
    orderId,
    title: "Test product",
    quantity: 1,
    unitPrice: 5_000,
    requiresShipping: false,
  } as never);
  await db.insert(orderItem).values({
    id: "oi_manual",
    storeId,
    orderId,
    itemId: lineId,
    unitPrice: 5_000,
    quantity: 1,
  } as never);

  return { ...seeded, cartId, orderId, lineId };
}

beforeEach(async () => {
  await resetDatabase();
});

describe("recordManualPaymentForStore", () => {
  test("records a manual capture and moves the order to captured", async () => {
    const { db, storeId, orderId } = await seedManualOrder();

    const result = await recordManualPaymentForStore(db, storeId, orderId, {
      amount: 5_000,
    });

    expect(result.payment.providerId).toBe("manual");
    expect(result.payment.amount).toBe(5_000);
    expect(result.payment.capturedAt).not.toBeNull();
    expect(result.capture.amount).toBe(5_000);

    const [paymentRow] = await db
      .select()
      .from(payment)
      .where(eq(payment.id, result.payment.id));
    expect(paymentRow.paymentCollectionId).toBe(
      result.payment.paymentCollectionId
    );
    expect(paymentRow.capturedAt).not.toBeNull();

    const [captureRow] = await db
      .select()
      .from(capture)
      .where(eq(capture.paymentId, result.payment.id));
    expect(captureRow.amount).toBe(5_000);
    expect(captureRow.id).toBe(result.capture.id);

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, orderId));
    expect(collectionRow.amount).toBe(5_000);
    expect(collectionRow.authorizedAmount).toBe(5_000);
    expect(collectionRow.capturedAmount).toBe(5_000);
    expect(collectionRow.status).toBe("completed");

    const after = await getOrderById(db, storeId, orderId);
    expect(after.paymentStatus).toBe("captured");
  });

  test("accumulates partial manual payments", async () => {
    const { db, storeId, orderId } = await seedManualOrder();

    await recordManualPaymentForStore(db, storeId, orderId, { amount: 2_000 });

    let [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, orderId));
    expect(collectionRow.capturedAmount).toBe(2_000);
    expect(collectionRow.status).toBe("partially_captured");
    let after = await getOrderById(db, storeId, orderId);
    expect(after.paymentStatus).toBe("partially_captured");

    await recordManualPaymentForStore(db, storeId, orderId, { amount: 3_000 });

    [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, orderId));
    expect(collectionRow.authorizedAmount).toBe(5_000);
    expect(collectionRow.capturedAmount).toBe(5_000);
    expect(collectionRow.status).toBe("completed");
    after = await getOrderById(db, storeId, orderId);
    expect(after.paymentStatus).toBe("captured");
  });

  test("refuses an order from another store", async () => {
    const { db, storeId } = await seedManualOrder();

    await db.insert(store).values({
      id: "str_other",
      name: "Other store",
      handle: "other-store",
    } as never);
    await db.insert(cart).values({
      id: "cart_other",
      storeId: "str_other",
      currencyCode: "usd",
    } as never);
    await db.insert(order).values({
      id: "ord_other",
      storeId: "str_other",
      cartId: "cart_other",
      displayId: 1,
      currencyCode: "usd",
    } as never);

    await expect(
      recordManualPaymentForStore(db, storeId, "ord_other", { amount: 100 })
    ).rejects.toMatchObject({ type: "not_found" });

    const otherPayments = await db
      .select()
      .from(payment)
      .where(eq(payment.storeId, "str_other"));
    expect(otherPayments).toHaveLength(0);
  });

  test("replaying an idempotency key does not charge twice", async () => {
    const { db, storeId, orderId } = await seedManualOrder();

    const first = await recordManualPaymentForStore(db, storeId, orderId, {
      amount: 5_000,
      idempotencyKey: "manual-once",
    });
    const replay = await recordManualPaymentForStore(db, storeId, orderId, {
      amount: 1_000,
      idempotencyKey: "manual-once",
    });

    expect(replay.payment.id).toBe(first.payment.id);
    expect(replay.capture.id).toBe(first.capture.id);

    const payments = await db
      .select()
      .from(payment)
      .where(eq(payment.paymentCollectionId, first.payment.paymentCollectionId));
    expect(payments).toHaveLength(1);

    const captures = await db
      .select()
      .from(capture)
      .where(eq(capture.paymentId, first.payment.id));
    expect(captures).toHaveLength(1);

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, orderId));
    expect(collectionRow.capturedAmount).toBe(5_000);

    const after = await getOrderById(db, storeId, orderId);
    expect(after.paymentStatus).toBe("captured");
  });

  test("rejects invalid and excess amounts", async () => {
    const { db, storeId, orderId } = await seedManualOrder();

    for (const amount of [0, -100, 1.5]) {
      await expect(
        recordManualPaymentForStore(db, storeId, orderId, { amount })
      ).rejects.toMatchObject({ type: "invalid_data" });
    }

    await expect(
      recordManualPaymentForStore(db, storeId, orderId, { amount: 5_001 })
    ).rejects.toMatchObject({ type: "invalid_data" });

    // Rejected requests must not leave an empty collection behind.
    const collections = await db.select().from(paymentCollection);
    expect(collections).toHaveLength(0);
    const payments = await db.select().from(payment);
    expect(payments).toHaveLength(0);
  });

  test("rejects a collection with an outstanding authorization", async () => {
    const { db, storeId, orderId, cartId } = await seedManualOrder();
    await db.insert(paymentCollection).values({
      id: "paycol_authorized",
      storeId,
      cartId,
      orderId,
      currencyCode: "usd",
      amount: 5_000,
      authorizedAmount: 2_000,
      capturedAmount: 0,
      status: "partially_authorized",
    } as never);

    await expect(
      recordManualPaymentForStore(db, storeId, orderId, { amount: 1_000 })
    ).rejects.toMatchObject({ type: "conflict" });

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.id, "paycol_authorized"));
    expect(collectionRow.authorizedAmount).toBe(2_000);
    expect(collectionRow.capturedAmount).toBe(0);
    const payments = await db.select().from(payment);
    expect(payments).toHaveLength(0);
  });

  test("rejects canceled and archived orders before creating a collection", async () => {
    const { db, storeId, orderId } = await seedManualOrder();

    for (const status of ["canceled", "archived"] as const) {
      await db.update(order).set({ status }).where(eq(order.id, orderId));
      await expect(
        recordManualPaymentForStore(db, storeId, orderId, { amount: 1_000 })
      ).rejects.toMatchObject({ type: "conflict" });
    }

    const collections = await db.select().from(paymentCollection);
    expect(collections).toHaveLength(0);
    const payments = await db.select().from(payment);
    expect(payments).toHaveLength(0);
  });

  test("does not mutate money when the order is canceled before the write", async () => {
    const { db, storeId, orderId } = await seedManualOrder();
    const collection = await createPaymentCollectionForStore(db, storeId, {
      orderId,
    });

    await expect(
      recordManualPaymentForStore(
        db,
        storeId,
        orderId,
        { amount: 5_000 },
        {
          // Cancels after the read-side guards but before the conditional
          // batch, exactly like a request interleaving the cancel commit.
          beforeWrite: async () => {
            await db
              .update(order)
              .set({ status: "canceled" })
              .where(eq(order.id, orderId));
          },
        }
      )
    ).rejects.toMatchObject({ type: "conflict" });

    const payments = await db.select().from(payment);
    expect(payments).toHaveLength(0);
    const captures = await db.select().from(capture);
    expect(captures).toHaveLength(0);

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.id, collection.id));
    expect(collectionRow.authorizedAmount).toBe(0);
    expect(collectionRow.capturedAmount).toBe(0);
    expect(collectionRow.amount).toBe(5_000);

    const [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(orderRow.status).toBe("canceled");
    expect(orderRow.paymentStatus).toBe("not_paid");
  });

  test("does not mutate money when the order is archived before the write", async () => {
    const { db, storeId, orderId } = await seedManualOrder();
    const collection = await createPaymentCollectionForStore(db, storeId, {
      orderId,
    });

    await expect(
      recordManualPaymentForStore(
        db,
        storeId,
        orderId,
        { amount: 5_000 },
        {
          beforeWrite: async () => {
            await db
              .update(order)
              .set({ status: "archived" })
              .where(eq(order.id, orderId));
          },
        }
      )
    ).rejects.toMatchObject({ type: "conflict" });

    const payments = await db.select().from(payment);
    expect(payments).toHaveLength(0);
    const captures = await db.select().from(capture);
    expect(captures).toHaveLength(0);

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.id, collection.id));
    expect(collectionRow.authorizedAmount).toBe(0);
    expect(collectionRow.capturedAmount).toBe(0);

    const [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(orderRow.status).toBe("archived");
    expect(orderRow.paymentStatus).toBe("not_paid");
  });

  test("rejects a second payment on a completed collection", async () => {
    const { db, storeId, orderId } = await seedManualOrder();
    await recordManualPaymentForStore(db, storeId, orderId, { amount: 5_000 });

    await expect(
      recordManualPaymentForStore(db, storeId, orderId, { amount: 1 })
    ).rejects.toMatchObject({ type: "conflict" });

    const payments = await db.select().from(payment);
    expect(payments).toHaveLength(1);
  });

  test("re-collects a refunded amount up to the refundable balance", async () => {
    const { db, storeId, orderId } = await seedManualOrder();
    const first = await recordManualPaymentForStore(db, storeId, orderId, {
      amount: 5_000,
    });

    await refundPaymentForStore(db, storeId, first.payment.id, {
      amount: 1_000,
    });

    // A plain partial refund leaves the order partially refunded.
    let after = await getOrderById(db, storeId, orderId);
    expect(after.paymentStatus).toBe("partially_refunded");

    // Gross captures are 5 000 with 1 000 refunded, so 1 000 is refundable
    // and may be collected offline again.
    const recollected = await recordManualPaymentForStore(
      db,
      storeId,
      orderId,
      { amount: 1_000 }
    );
    expect(recollected.payment.amount).toBe(1_000);
    expect(recollected.capture.amount).toBe(1_000);

    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, orderId));
    expect(collection.authorizedAmount).toBe(6_000);
    expect(collection.capturedAmount).toBe(6_000);
    expect(collection.refundedAmount).toBe(1_000);
    // The collection amount is gross of the refund, so the counters stay
    // valid (authorized/captured never exceed the collection amount).
    expect(collection.amount).toBe(6_000);
    expect(collection.status).toBe("completed");

    // Net captured now covers the order total again, so the refund must no
    // longer dominate the order payment status.
    after = await getOrderById(db, storeId, orderId);
    expect(after.paymentStatus).toBe("captured");
  });

  test("marks a full refund refunded and returns to captured after re-collection", async () => {
    const { db, storeId, orderId } = await seedManualOrder();
    const first = await recordManualPaymentForStore(db, storeId, orderId, {
      amount: 5_000,
    });

    await refundPaymentForStore(db, storeId, first.payment.id, {
      amount: 5_000,
    });
    expect((await getOrderById(db, storeId, orderId)).paymentStatus).toBe(
      "refunded"
    );

    const second = await recordManualPaymentForStore(db, storeId, orderId, {
      amount: 5_000,
    });
    expect((await getOrderById(db, storeId, orderId)).paymentStatus).toBe(
      "captured"
    );

    // A later partial refund drops the net position below the order total.
    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, orderId));
    expect(collection.capturedAmount).toBe(10_000);
    expect(collection.refundedAmount).toBe(5_000);
    await refundPaymentForStore(db, storeId, second.payment.id, {
      amount: 1_000,
    });
    expect((await getOrderById(db, storeId, orderId)).paymentStatus).toBe(
      "partially_refunded"
    );

    await recordManualPaymentForStore(db, storeId, orderId, {
      amount: 1_000,
    });
    expect((await getOrderById(db, storeId, orderId)).paymentStatus).toBe(
      "captured"
    );
  });

  test("rejects a manual payment above the refundable balance", async () => {
    const { db, storeId, orderId } = await seedManualOrder();
    const first = await recordManualPaymentForStore(db, storeId, orderId, {
      amount: 5_000,
    });
    await refundPaymentForStore(db, storeId, first.payment.id, {
      amount: 1_000,
    });

    await expect(
      recordManualPaymentForStore(db, storeId, orderId, { amount: 1_001 })
    ).rejects.toMatchObject({ type: "invalid_data" });

    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, orderId));
    expect(collection.capturedAmount).toBe(5_000);
    expect(collection.refundedAmount).toBe(1_000);
    expect(collection.amount).toBe(5_000);

    const payments = await db.select().from(payment);
    expect(payments).toHaveLength(1);
  });

  test("maps a different-key overpay race to a conflict", async () => {
    const { db, storeId, orderId } = await seedManualOrder();
    await createPaymentCollectionForStore(db, storeId, { orderId });

    // Hold both requests after their read-side guards so both believe the
    // full amount is outstanding and only the database trigger can decide.
    let release!: () => void;
    const bothArrived = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrived = 0;
    const beforeWrite = async () => {
      arrived += 1;
      if (arrived === 2) {
        release();
      }
      await bothArrived;
    };

    const results = await Promise.allSettled([
      recordManualPaymentForStore(
        db,
        storeId,
        orderId,
        { amount: 5_000, idempotencyKey: "overpay-a" },
        { beforeWrite }
      ),
      recordManualPaymentForStore(
        db,
        storeId,
        orderId,
        { amount: 5_000, idempotencyKey: "overpay-b" },
        { beforeWrite }
      ),
    ]);

    const fulfilled = results.filter(
      (result) => result.status === "fulfilled"
    );
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const reason = rejected[0]?.status === "rejected" ? rejected[0].reason : null;
    expect(reason).toBeInstanceOf(CommerceError);
    expect(reason).toMatchObject({ type: "conflict" });
    expect(String((reason as Error).message)).not.toMatch(
      /payment_amount_exceeded|SQLITE/i
    );

    const payments = await db.select().from(payment);
    expect(payments).toHaveLength(1);
    const captures = await db.select().from(capture);
    expect(captures).toHaveLength(1);

    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, orderId));
    expect(collection.capturedAmount).toBe(5_000);
    expect(collection.status).toBe("completed");
  });

  test("emits a live fully_captured flag for concurrent partial payments", async () => {
    const { db, storeId, orderId } = await seedManualOrder();

    // Hold both requests after their read-side guards so both pre-reads see
    // zero captured. Without the live subquery both events would claim
    // fully_captured: false (each pre-read only knows its own partial amount).
    let release!: () => void;
    const bothArrived = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrived = 0;
    const beforeWrite = async () => {
      arrived += 1;
      if (arrived === 2) {
        release();
      }
      await bothArrived;
    };

    await Promise.all([
      recordManualPaymentForStore(
        db,
        storeId,
        orderId,
        { amount: 2_000 },
        { beforeWrite }
      ),
      recordManualPaymentForStore(
        db,
        storeId,
        orderId,
        { amount: 3_000 },
        { beforeWrite }
      ),
    ]);

    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "payment.captured")
        )
      );
    expect(events).toHaveLength(2);
    const flags = events
      .map(
        (event) =>
          (event.payload as { fully_captured?: boolean }).fully_captured
      )
      .sort();
    expect(flags).toEqual([false, true]);
  });

  test("concurrent same-key requests create one payment", async () => {
    const { db, storeId, orderId } = await seedManualOrder();

    const results = await Promise.allSettled([
      recordManualPaymentForStore(db, storeId, orderId, {
        amount: 5_000,
        idempotencyKey: "race-key",
      }),
      recordManualPaymentForStore(db, storeId, orderId, {
        amount: 5_000,
        idempotencyKey: "race-key",
      }),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    expect(fulfilled).toHaveLength(2);
    const paymentIds = new Set(
      fulfilled.map((result) =>
        result.status === "fulfilled" ? result.value.payment.id : ""
      )
    );
    expect(paymentIds.size).toBe(1);

    const payments = await db.select().from(payment);
    expect(payments).toHaveLength(1);
    const captures = await db.select().from(capture);
    expect(captures).toHaveLength(1);

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, orderId));
    expect(collectionRow.capturedAmount).toBe(5_000);
    expect(collectionRow.status).toBe("completed");
  });

  test("concurrent partial payments complete a collection exactly covered", async () => {
    const { db, storeId, orderId } = await seedManualOrder();

    await Promise.all([
      recordManualPaymentForStore(db, storeId, orderId, { amount: 2_000 }),
      recordManualPaymentForStore(db, storeId, orderId, { amount: 3_000 }),
    ]);

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, orderId));
    expect(collectionRow.authorizedAmount).toBe(5_000);
    expect(collectionRow.capturedAmount).toBe(5_000);
    expect(collectionRow.status).toBe("completed");
    expect(collectionRow.completedAt).not.toBeNull();

    const [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(orderRow.paymentStatus).toBe("captured");
    expect(orderRow.status).toBe("completed");
  });

  test("creates a collection without a session when the order has none", async () => {
    const { db, storeId, orderId } = await seedManualOrder();

    const grown = await growPaymentCollectionToOrderTotalForStore(
      db,
      storeId,
      orderId
    );
    expect(grown?.amount).toBe(5_000);
    expect(grown?.status).toBe("not_paid");

    const sessions = await db
      .select()
      .from(paymentSession)
      .where(eq(paymentSession.paymentCollectionId, grown!.id));
    expect(sessions).toHaveLength(0);
  });

  test("growing an already covering collection is a no-op", async () => {
    const { db, storeId, orderId } = await seedManualOrder();

    const first = await growPaymentCollectionToOrderTotalForStore(
      db,
      storeId,
      orderId
    );
    const second = await growPaymentCollectionToOrderTotalForStore(
      db,
      storeId,
      orderId
    );

    expect(second?.id).toBe(first?.id);
    expect(second?.amount).toBe(5_000);
    const collections = await db.select().from(paymentCollection);
    expect(collections).toHaveLength(1);
    const sessions = await db.select().from(paymentSession);
    expect(sessions).toHaveLength(0);
  });

  test("refuses a payment collection for a hidden draft or edit cart", async () => {
    const { db, storeId } = await seedManualOrder();

    const hidden = [
      ["cart_hidden_draft", { draftOrder: true }],
      ["cart_hidden_edit", { orderEdit: true }],
    ] as const;
    for (const [id, metadata] of hidden) {
      await db.insert(cart).values({
        id,
        storeId,
        currencyCode: "usd",
        metadata,
      } as never);
      await expect(
        createPaymentCollectionForStore(db, storeId, { cartId: id })
      ).rejects.toMatchObject({ type: "not_found" });
    }

    const collections = await db.select().from(paymentCollection);
    expect(collections).toHaveLength(0);
  });

  test("grows the collection to the edited order total", async () => {
    const { db, storeId, orderId } = await seedManualOrder();
    await recordManualPaymentForStore(db, storeId, orderId, { amount: 5_000 });

    // The order edit added a line; the confirm batch must run before the
    // growth helper so the new total is visible.
    await db.insert(orderLineItem).values({
      id: "item_line_growth",
      storeId,
      orderId,
      title: "Added after payment",
      quantity: 1,
      unitPrice: 2_000,
      requiresShipping: false,
    } as never);
    await db.insert(orderItem).values({
      id: "oi_growth",
      storeId,
      orderId,
      itemId: "item_line_growth",
      unitPrice: 2_000,
      quantity: 1,
    } as never);

    const grown = await growPaymentCollectionToOrderTotalForStore(
      db,
      storeId,
      orderId
    );
    expect(grown?.amount).toBe(7_000);
    expect(grown?.capturedAmount).toBe(5_000);
    expect(grown?.status).toBe("partially_captured");

    const [after] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(after.paymentStatus).toBe("partially_captured");

    const sessions = await db
      .select()
      .from(paymentSession)
      .where(eq(paymentSession.paymentCollectionId, grown!.id));
    expect(sessions).toHaveLength(0);
  });

  test("grows the collection gross of refunds after an edit", async () => {
    const { db, storeId, orderId } = await seedManualOrder();
    const first = await recordManualPaymentForStore(db, storeId, orderId, {
      amount: 5_000,
    });
    await refundPaymentForStore(db, storeId, first.payment.id, {
      amount: 1_000,
    });

    await db.insert(orderLineItem).values({
      id: "item_line_refund_growth",
      storeId,
      orderId,
      title: "Added after refund",
      quantity: 1,
      unitPrice: 2_000,
      requiresShipping: false,
    } as never);
    await db.insert(orderItem).values({
      id: "oi_refund_growth",
      storeId,
      orderId,
      itemId: "item_line_refund_growth",
      unitPrice: 2_000,
      quantity: 1,
    } as never);

    const grown = await growPaymentCollectionToOrderTotalForStore(
      db,
      storeId,
      orderId
    );
    // New total 7 000 + 1 000 refunded = 8 000 gross; net outstanding is
    // 7 000 - (5 000 - 1 000) = 3 000.
    expect(grown?.amount).toBe(8_000);
    expect(grown?.capturedAmount).toBe(5_000);
    expect(grown?.refundedAmount).toBe(1_000);
    expect(grown?.status).toBe("partially_captured");

    const [after] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(after.paymentStatus).toBe("partially_refunded");
  });
});

// ---------------------------------------------------------------------------
// HTTP surface
// ---------------------------------------------------------------------------

const PASSWORD = "supersecret123";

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

  const setCookie = signIn.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/better-auth\.session_token=[^;]+/);
  if (!match) {
    throw new Error("no session cookie issued");
  }
  return match[0];
}

describe("POST /orders/:id/payments/manual", () => {
  let cookie = "";
  let storeId = "";
  let orderId = "";

  beforeEach(async () => {
    const seeded = await seedManualOrder();
    storeId = seeded.storeId;
    orderId = seeded.orderId;

    const email = "manual-owner@example.com";
    cookie = await signUpAndSignIn(email);
    await env.DB.prepare(
      "insert into store_member (id, store_id, user_id, role) values ('stmem_manual_owner', ?, (select id from user where email = ?), 'owner')"
    )
      .bind(storeId, email)
      .run();
  });

  test("an admin records a manual payment", async () => {
    const res = await app.request(
      `http://localhost/api/orders/${orderId}/payments/manual`,
      {
        method: "POST",
        headers: {
          cookie,
          "x-store-id": storeId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ amount: 5_000, idempotencyKey: "http-1" }),
      },
      env
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      payment: { providerId: string; amount: number };
      capture: { amount: number; idempotencyKey: string | null };
    };
    expect(body.payment.providerId).toBe("manual");
    expect(body.payment.amount).toBe(5_000);
    expect(body.capture.amount).toBe(5_000);
    expect(body.capture.idempotencyKey).toBe("http-1");

    const after = await getOrderById(testDb(), storeId, orderId);
    expect(after.paymentStatus).toBe("captured");
  });

  test("requires a session", async () => {
    const res = await app.request(
      `http://localhost/api/orders/${orderId}/payments/manual`,
      {
        method: "POST",
        headers: {
          "x-store-id": storeId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ amount: 5_000 }),
      },
      env
    );
    expect(res.status).toBe(401);
  });

  test("rejects a non-positive amount before writing", async () => {
    const res = await app.request(
      `http://localhost/api/orders/${orderId}/payments/manual`,
      {
        method: "POST",
        headers: {
          cookie,
          "x-store-id": storeId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ amount: 0 }),
      },
      env
    );
    expect(res.status).toBe(400);
  });

  test("replays the same Idempotency-Key header without a second payment", async () => {
    const send = () =>
      app.request(
        `http://localhost/api/orders/${orderId}/payments/manual`,
        {
          method: "POST",
          headers: {
            cookie,
            "x-store-id": storeId,
            "Content-Type": "application/json",
            "Idempotency-Key": "header-once",
          },
          body: JSON.stringify({ amount: 5_000 }),
        },
        env
      );

    const first = await send();
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as {
      payment: { id: string; paymentCollectionId: string };
    };

    const second = await send();
    expect(second.status).toBe(201);
    const secondBody = (await second.json()) as { payment: { id: string } };
    expect(secondBody.payment.id).toBe(firstBody.payment.id);

    const db = testDb();
    const payments = await db
      .select()
      .from(payment)
      .where(eq(payment.paymentCollectionId, firstBody.payment.paymentCollectionId));
    expect(payments).toHaveLength(1);
    const captures = await db
      .select()
      .from(capture)
      .where(eq(capture.paymentId, firstBody.payment.id));
    expect(captures).toHaveLength(1);
  });

  test("hides orders from other stores", async () => {
    const db = testDb();
    await db.insert(store).values({
      id: "str_other_http",
      name: "Other store",
      handle: "other-http-store",
    } as never);
    await db.insert(cart).values({
      id: "cart_other_http",
      storeId: "str_other_http",
      currencyCode: "usd",
    } as never);
    await db.insert(order).values({
      id: "ord_other_http",
      storeId: "str_other_http",
      cartId: "cart_other_http",
      displayId: 1,
      currencyCode: "usd",
    } as never);

    const res = await app.request(
      "http://localhost/api/orders/ord_other_http/payments/manual",
      {
        method: "POST",
        headers: {
          cookie,
          "x-store-id": storeId,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ amount: 100 }),
      },
      env
    );
    expect(res.status).toBe(404);

    const otherPayments = await db
      .select()
      .from(payment)
      .where(eq(payment.storeId, "str_other_http"));
    expect(otherPayments).toHaveLength(0);
  });
});
