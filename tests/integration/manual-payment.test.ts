import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, test } from "vitest";

import { eq } from "drizzle-orm";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  capture,
  cart,
  getOrderById,
  growPaymentCollectionToOrderTotalForStore,
  order,
  orderItem,
  orderLineItem,
  payment,
  paymentCollection,
  paymentSession,
  recordManualPaymentForStore,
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

    const [collectionRow] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, orderId));
    expect(collectionRow?.capturedAmount ?? 0).toBe(0);
    const payments = await db.select().from(payment);
    expect(payments).toHaveLength(0);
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
});
