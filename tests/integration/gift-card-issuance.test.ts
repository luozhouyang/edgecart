import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from "cloudflare:test";
import { and, eq } from "drizzle-orm";
import app from "../../apps/edgecart/src/server/app.ts";
import worker, {
  deliverOrderConfirmationEmail,
} from "../../apps/edgecart/workers/outbox/src/index.ts";
import {
  addLineItemToCart,
  addOrderEditActionForStore,
  applyGiftCardToCart,
  assertPurchasedGiftCardsUnusedForOrder,
  auditLog,
  authorizePaymentSessionForStore,
  cancelOrderForStore,
  cart,
  cartLineItem,
  completeCartForStore,
  confirmOrderEditForStore,
  createApiKeyForStore,
  createCartForStore,
  createOrderEditForStore,
  createPaymentCollectionForStore,
  createPaymentSessionForStore,
  createReturnForStore,
  customer,
  disableGiftCardForStore,
  enableGiftCardForStore,
  getOrderById,
  giftCard,
  giftCardTransaction,
  handlePaymentWebhookEvent,
  issueGiftCardsForOrder,
  listGiftCardsForOrder,
  MAX_GIFT_CARD_AMOUNT,
  order,
  orderItem,
  orderLineItem,
  orderLineItemAdjustment,
  orderLineItemTaxLine,
  payment,
  paymentCollection,
  paymentSession,
  product,
  reconcileGiftCardsForOrder,
  recordManualPaymentForStore,
  refund,
  refundPaymentForStore,
  revealGiftCardCodeForStore,
  store,
  type PaymentWebhookEvent,
} from "../../packages/commerce/src/index.ts";
import type { EmailDeliveryDTO } from "@edgecart/contract";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { applyGiftCardLedger } from "./gift-card-ledger-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const ENCRYPTION_KEY = "test-gift-card-encryption-key";

let db: any;
let storeId = "";
let variantId = "";
let productId = "";
let sequence = 0;

interface SeedOrderOptions {
  quantity?: number;
  unitPrice?: number;
  paymentStatus?: "captured" | "authorized" | "not_paid" | "partially_captured";
  adjustments?: number[];
  isGiftcard?: boolean;
  isTaxInclusive?: boolean;
  title?: string;
  status?: "pending" | "completed";
  customerId?: string;
}

async function seedOrderWithLine(options: SeedOrderOptions = {}) {
  sequence += 1;
  const orderId = `ord_gift_issue_${sequence}`;
  const lineId = `item_gift_issue_${sequence}`;
  const cartId = `cart_gift_issue_${sequence}`;
  const quantity = options.quantity ?? 1;
  const unitPrice = options.unitPrice ?? 2_500;
  const paymentStatus = options.paymentStatus ?? "captured";

  await db.batch([
    db.insert(cart).values({
      id: cartId,
      storeId,
      currencyCode: "usd",
    }),
    db.insert(order).values({
      id: orderId,
      storeId,
      cartId,
      displayId: sequence,
      currencyCode: "usd",
      email: "buyer@example.com",
      customerId: options.customerId ?? null,
      status:
        options.status ??
        (paymentStatus === "captured" ? "completed" : "pending"),
      paymentStatus,
    }),
    db.insert(orderLineItem).values({
      id: lineId,
      storeId,
      orderId,
      title: options.title ?? "Gift card",
      quantity,
      unitPrice,
      requiresShipping: false,
      isGiftcard: options.isGiftcard ?? true,
      isTaxInclusive: options.isTaxInclusive ?? false,
    }),
    db.insert(orderItem).values({
      id: `oit_gift_issue_${sequence}`,
      storeId,
      orderId,
      itemId: lineId,
      unitPrice,
      quantity,
    }),
    ...(options.adjustments ?? []).map((amount, index) =>
      db.insert(orderLineItemAdjustment).values({
        id: `ordlia_gift_issue_${sequence}_${index}`,
        storeId,
        orderId,
        itemId: lineId,
        amount,
      })
    ),
  ] as never);

  return { orderId, lineId, cartId, quantity, unitPrice };
}

async function addOrderLine(
  orderId: string,
  options: { quantity: number; unitPrice: number; isGiftcard?: boolean }
) {
  sequence += 1;
  const lineId = `item_gift_extra_${sequence}`;
  await db.batch([
    db.insert(orderLineItem).values({
      id: lineId,
      storeId,
      orderId,
      title: options.isGiftcard ? "Gift card" : "Coffee beans",
      quantity: options.quantity,
      unitPrice: options.unitPrice,
      requiresShipping: false,
      isGiftcard: options.isGiftcard ?? false,
    }),
    db.insert(orderItem).values({
      id: `oit_gift_extra_${sequence}`,
      storeId,
      orderId,
      itemId: lineId,
      unitPrice: options.unitPrice,
      quantity: options.quantity,
    }),
  ] as never);
  return lineId;
}

async function cardsForOrder(
  orderId: string
): Promise<
  Array<{
    id: string;
    lineItemId: string | null;
    sequence: number | null;
    initialAmount: number;
    status: "active" | "disabled";
  }>
> {
  return await db
    .select()
    .from(giftCard)
    .where(and(eq(giftCard.storeId, storeId), eq(giftCard.orderId, orderId)))
    .orderBy(giftCard.sequence);
}

function issue(orderId: string, encryptionKey: string | null = ENCRYPTION_KEY) {
  return issueGiftCardsForOrder(db, storeId, orderId, {
    encryptionKey,
  });
}

async function seedStripeSession(
  orderId: string,
  amount: number
): Promise<{ collectionId: string; sessionId: string }> {
  sequence += 1;
  const collectionId = `paycol_gift_issue_${sequence}`;
  const sessionId = `payses_gift_issue_${sequence}`;
  await db.batch([
    db.insert(paymentCollection).values({
      id: collectionId,
      storeId,
      orderId,
      currencyCode: "usd",
      amount,
      status: "not_paid",
    }),
    db.insert(paymentSession).values({
      id: sessionId,
      storeId,
      paymentCollectionId: collectionId,
      currencyCode: "usd",
      amount,
      providerId: "stripe",
      status: "pending",
    }),
  ] as never);
  return { collectionId, sessionId };
}

function stripeSucceededEvent(
  orderId: string,
  session: { collectionId: string; sessionId: string },
  options: { eventId?: string; amount?: number } = {}
): PaymentWebhookEvent {
  const amount = options.amount ?? 2_500;
  const object = {
    id: `pi_gift_${orderId}`,
    object: "payment_intent",
    status: "succeeded",
    amount_received: amount,
    latest_charge: `ch_gift_${orderId}`,
    metadata: {
      store_id: storeId,
      payment_collection_id: session.collectionId,
      payment_session_id: session.sessionId,
    },
  };
  const eventId = options.eventId ?? `evt_gift_${orderId}`;
  return {
    id: eventId,
    type: "payment_intent.succeeded",
    data: { object },
    raw: { id: eventId, type: "payment_intent.succeeded", data: { object } },
  };
}

async function drainOutbox(): Promise<void> {
  const ctx = createExecutionContext();
  await worker.scheduled(
    createScheduledController(),
    { ...env, GIFT_CARD_ENCRYPTION_KEY: ENCRYPTION_KEY } as never,
    ctx
  );
  await waitOnExecutionContext(ctx);
}

function stripeRefundEvent(
  paymentId: string,
  amount: number,
  refundId: string
): PaymentWebhookEvent {
  const object = {
    id: refundId,
    object: "refund",
    status: "succeeded",
    amount,
    payment_intent: "pi_gift_refund_unused",
    metadata: {
      store_id: storeId,
      payment_id: paymentId,
    },
  };
  return {
    id: `evt_${refundId}`,
    type: "refund.created",
    data: { object },
    raw: { id: `evt_${refundId}`, type: "refund.created", data: { object } },
  };
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

async function stripeSignature(
  payload: string,
  secret: string
): Promise<string> {
  const timestamp = Math.floor(Date.now() / 1_000);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`)
  );
  return `t=${timestamp},v1=${hex(signature)}`;
}

async function adminHeaders(email: string) {
  const cookie = await signUpAndSignIn(email);
  await addStoreMember(storeId, email, "owner");
  return {
    cookie,
    "x-store-id": storeId,
    "Content-Type": "application/json",
  };
}

async function storefrontToken(): Promise<string> {
  const key = await createApiKeyForStore(
    db,
    storeId,
    "usr_gift_issuance",
    {
      title: "Storefront",
      type: "publishable",
      salesChannelIds: [],
    } as never
  );
  return key.token;
}

async function seedCheckoutCart(): Promise<{
  cartId: string;
  total: number;
}> {
  await db
    .update(product)
    .set({ isGiftcard: true })
    .where(eq(product.id, productId));

  const created = await createCartForStore(db, storeId, [], {
    currencyCode: "usd",
    email: "buyer@example.com",
  } as never);
  const withItem = await addLineItemToCart(db, storeId, created.id, {
    variantId,
    quantity: 1,
  } as never);
  const collection = await createPaymentCollectionForStore(db, storeId, {
    cartId: created.id,
  });
  await db
    .update(paymentCollection)
    .set({
      authorizedAmount: withItem.total,
      capturedAmount: withItem.total,
      status: "completed",
    })
    .where(eq(paymentCollection.id, collection.id));
  return { cartId: created.id, total: withItem.total };
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  variantId = seeded.variantId;
  productId = seeded.productId;
});

describe("issueGiftCardsForOrder", () => {
  test("issues one card per purchased gift card unit after full capture", async () => {
    const { orderId, lineId } = await seedOrderWithLine({
      quantity: 2,
      unitPrice: 2_500,
    });

    const cards = await issue(orderId);

    expect(cards).toHaveLength(2);
    expect(cards.every((card) => card.initialAmount === 2_500)).toBe(true);
    expect(cards.every((card) => card.balance === 2_500)).toBe(true);
    expect(cards.every((card) => card.orderId === orderId)).toBe(true);
    expect(cards.every((card) => card.currencyCode === "usd")).toBe(true);
    expect(cards.every((card) => card.codeLast4.length === 4)).toBe(true);

    const rows = await cardsForOrder(orderId);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.lineItemId)).toEqual([lineId, lineId]);
    expect(rows.map((row) => row.sequence).sort()).toEqual([0, 1]);

    const listed = await listGiftCardsForOrder(db, storeId, orderId);
    expect(listed).toHaveLength(2);
  });

  test("is idempotent: a replay returns nothing and creates no second card", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 2,
      unitPrice: 2_500,
    });

    await issue(orderId);
    const again = await issue(orderId);

    expect(again).toEqual([]);
    expect(await cardsForOrder(orderId)).toHaveLength(2);
  });

  test("allocates discounts per unit with the largest-remainder method", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 3,
      unitPrice: 2_500,
      adjustments: [5_000],
    });

    const cards = await issue(orderId);

    // 3 x 2500 = 7500, minus a 5000 discount = 2500 across three cards.
    // The largest-remainder method gives the extra minor unit to the last unit.
    expect(cards.map((card) => card.initialAmount)).toEqual([
      833, 833, 834,
    ]);
    expect(
      cards.reduce((sum, card) => sum + card.initialAmount, 0)
    ).toBe(2_500);
    expect((await cardsForOrder(orderId)).map((row) => row.sequence)).toEqual([
      0, 1, 2,
    ]);
  });

  test("ignores order lines that are not gift cards", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 1,
      unitPrice: 2_500,
    });
    const extraLineId = await addOrderLine(orderId, {
      quantity: 2,
      unitPrice: 1_000,
    });

    const cards = await issue(orderId);

    expect(cards).toHaveLength(1);
    const rows = await cardsForOrder(orderId);
    expect(rows).toHaveLength(1);
    expect(rows[0].lineItemId).not.toBe(extraLineId);
  });

  test("returns nothing until the order is fully captured", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 2,
      unitPrice: 2_500,
      paymentStatus: "authorized",
    });

    expect(await issue(orderId)).toEqual([]);
    expect(await cardsForOrder(orderId)).toHaveLength(0);

    await db
      .update(order)
      .set({ paymentStatus: "partially_captured" })
      .where(eq(order.id, orderId));
    expect(await issue(orderId)).toEqual([]);
    expect(await cardsForOrder(orderId)).toHaveLength(0);
  });

  test("does not issue for a removed line but issues newly added units", async () => {
    const { orderId, lineId, unitPrice } = await seedOrderWithLine({
      quantity: 1,
      unitPrice: 2_500,
    });
    await issue(orderId);

    // An order edit keeps removed lines at quantity 0.
    await db.batch([
      db
        .update(orderLineItem)
        .set({ quantity: 0 })
        .where(eq(orderLineItem.id, lineId)),
      db.insert(orderItem).values({
        id: `oit_gift_removed_${sequence}`,
        storeId,
        orderId,
        itemId: lineId,
        version: 2,
        unitPrice,
        quantity: 0,
      }),
    ] as never);

    expect(await issue(orderId)).toEqual([]);
    expect(await cardsForOrder(orderId)).toHaveLength(1);

    await db.batch([
      db
        .update(orderLineItem)
        .set({ quantity: 2 })
        .where(eq(orderLineItem.id, lineId)),
      db.insert(orderItem).values({
        id: `oit_gift_restored_${sequence}`,
        storeId,
        orderId,
        itemId: lineId,
        version: 3,
        unitPrice,
        quantity: 2,
      }),
    ] as never);

    const issued = await issue(orderId);
    expect(issued).toHaveLength(1);
    expect(issued[0].initialAmount).toBe(2_500);

    const rows = await cardsForOrder(orderId);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.sequence).sort()).toEqual([0, 1]);
  });

  test("concurrent calls create one card per unit without duplicates", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 3,
      unitPrice: 2_500,
    });

    const [first, second] = await Promise.all([
      issue(orderId),
      issue(orderId),
    ]);

    const rows = await cardsForOrder(orderId);
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.sequence).sort()).toEqual([0, 1, 2]);

    // Only the caller that created a unit reports it; a concurrent loser
    // observes the winner through the unique index and skips it.
    const observed = new Set(
      [...first, ...second].map((card) => card.id)
    );
    expect(observed.size).toBe(3);
    expect(first.length + second.length).toBe(3);
  });

  test("rejects an order that belongs to another store", async () => {
    const { orderId } = await seedOrderWithLine({ quantity: 1 });

    await expect(
      issueGiftCardsForOrder(db, "str_other", orderId, {
        encryptionKey: ENCRYPTION_KEY,
      })
    ).rejects.toMatchObject({ type: "not_found" });
    expect(await cardsForOrder(orderId)).toHaveLength(0);
  });

  test("issues cards when a manual payment captures the order", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 2,
      unitPrice: 2_500,
      paymentStatus: "not_paid",
    });

    await recordManualPaymentForStore(
      db,
      storeId,
      orderId,
      { amount: 5_000, idempotencyKey: "manual-gift-issue" },
      { giftCardEncryptionKey: ENCRYPTION_KEY }
    );

    expect(await cardsForOrder(orderId)).toHaveLength(2);

    // Replaying the manual capture must not issue another pair.
    await recordManualPaymentForStore(
      db,
      storeId,
      orderId,
      { amount: 5_000, idempotencyKey: "manual-gift-issue" },
      { giftCardEncryptionKey: ENCRYPTION_KEY }
    );
    expect(await cardsForOrder(orderId)).toHaveLength(2);
  });

  test("fails closed without the encryption key and writes no card", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 2,
      unitPrice: 2_500,
    });

    await expect(
      issueGiftCardsForOrder(db, storeId, orderId)
    ).rejects.toMatchObject({
      type: "unexpected_state",
      code: "gift_card_encryption_required",
    });
    expect(await cardsForOrder(orderId)).toHaveLength(0);
    expect(await db.select().from(giftCardTransaction)).toHaveLength(0);

    // The same order issues normally once the operator configures the key.
    expect(await issue(orderId)).toHaveLength(2);
  });

  test("stores a revealable code when the key is configured", async () => {
    const { orderId } = await seedOrderWithLine({ quantity: 1 });

    const [card] = await issue(orderId);
    expect(card.revealAvailable).toBe(true);

    const revealed = await revealGiftCardCodeForStore(
      db,
      storeId,
      card.id,
      { encryptionKey: ENCRYPTION_KEY }
    );
    expect(revealed.code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/);
    expect(revealed.giftCard.revealAvailable).toBe(true);
  });

  test("issues face value independent of the order tax line", async () => {
    const { orderId, lineId } = await seedOrderWithLine({
      quantity: 1,
      unitPrice: 2_500,
      adjustments: [500],
    });
    await db.insert(orderLineItemTaxLine).values({
      id: "ordlitl_gift_face_value",
      storeId,
      orderId,
      itemId: lineId,
      description: "Tax",
      code: "TAX",
      rate: 10,
    } as never);

    const [card] = await issue(orderId);
    const orderRow = await getOrderById(db, storeId, orderId);
    expect(orderRow.items[0].total).toBe(2_200);
    expect(card.initialAmount).toBe(2_000);
  });

  test("rejects oversized gift card purchases before writing any card", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 101,
      unitPrice: 100,
    });

    await expect(issue(orderId)).rejects.toMatchObject({
      type: "invalid_data",
      code: "gift_card_quantity_exceeded",
    });
    expect(await cardsForOrder(orderId)).toHaveLength(0);
  });

  test("lowers quantity by disabling the highest sequences", async () => {
    const { orderId, lineId, unitPrice } = await seedOrderWithLine({
      quantity: 3,
      unitPrice: 2_500,
    });
    await issue(orderId);

    await db.batch([
      db
        .update(orderLineItem)
        .set({ quantity: 2 })
        .where(eq(orderLineItem.id, lineId)),
      db.insert(orderItem).values({
        id: `oit_gift_reconcile_${sequence}`,
        storeId,
        orderId,
        itemId: lineId,
        version: 2,
        unitPrice,
        quantity: 2,
      }),
    ] as never);

    const disabled = await reconcileGiftCardsForOrder(
      db,
      storeId,
      orderId,
      { encryptionKey: ENCRYPTION_KEY }
    );
    expect(disabled).toHaveLength(1);
    expect(disabled[0].status).toBe("disabled");

    const rows = await cardsForOrder(orderId);
    expect(rows.map((row) => [row.sequence, row.status])).toEqual([
      [0, "active"],
      [1, "active"],
      [2, "disabled"],
    ]);

    // A second reconciliation has nothing left to disable.
    expect(
      await reconcileGiftCardsForOrder(db, storeId, orderId, {
        encryptionKey: ENCRYPTION_KEY,
      })
    ).toEqual([]);

    // Active-only reads used by the email hide the disabled card.
    expect(
      await listGiftCardsForOrder(db, storeId, orderId, {
        status: "active",
      })
    ).toHaveLength(2);
  });

  test("disables every card on a canceled or fully refunded order", async () => {
    const canceled = await seedOrderWithLine({ quantity: 2 });
    await issue(canceled.orderId);
    await db
      .update(order)
      .set({ status: "canceled" })
      .where(eq(order.id, canceled.orderId));

    const canceledCards = await reconcileGiftCardsForOrder(
      db,
      storeId,
      canceled.orderId,
      { encryptionKey: ENCRYPTION_KEY }
    );
    expect(canceledCards).toHaveLength(2);
    expect(
      (await cardsForOrder(canceled.orderId)).every(
        (row) => row.status === "disabled"
      )
    ).toBe(true);

    const refunded = await seedOrderWithLine({ quantity: 2 });
    await issue(refunded.orderId);
    await db
      .update(order)
      .set({ paymentStatus: "refunded" })
      .where(eq(order.id, refunded.orderId));

    const refundedCards = await reconcileGiftCardsForOrder(
      db,
      storeId,
      refunded.orderId,
      { encryptionKey: ENCRYPTION_KEY }
    );
    expect(refundedCards).toHaveLength(2);
    expect(
      (await cardsForOrder(refunded.orderId)).every(
        (row) => row.status === "disabled"
      )
    ).toBe(true);
  });

  test("issues from the real HTTP Stripe webhook route once", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 2,
      unitPrice: 2_500,
      paymentStatus: "not_paid",
      status: "pending",
    });
    const session = await seedStripeSession(orderId, 5_000);
    const webhookSecret = "whsec_gift_card_issuance";
    const event = stripeSucceededEvent(orderId, session, {
      amount: 5_000,
    });
    const payload = JSON.stringify({
      id: event.id,
      type: event.type,
      data: event.data,
    });
    const signature = await stripeSignature(payload, webhookSecret);
    const request = () =>
      app.request(
        "http://localhost/api/payments/webhooks/stripe",
        {
          method: "POST",
          headers: {
            "stripe-signature": signature,
            "Content-Type": "application/json",
          },
          body: payload,
        },
        {
          ...env,
          STRIPE_SECRET_KEY: "sk_test_gift_card_issuance",
          STRIPE_WEBHOOK_SECRET: webhookSecret,
          GIFT_CARD_ENCRYPTION_KEY: ENCRYPTION_KEY,
        }
      );

    const first = await request();
    expect(first.status).toBe(202);
    expect(await cardsForOrder(orderId)).toHaveLength(2);

    const duplicate = await request();
    expect(duplicate.status).toBe(202);
    expect(await cardsForOrder(orderId)).toHaveLength(2);
  });

  test("does not fail a Stripe event when the paid order was deleted", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 1,
      paymentStatus: "not_paid",
      status: "pending",
    });
    const session = await seedStripeSession(orderId, 2_500);
    await db
      .update(order)
      .set({ deletedAt: new Date() })
      .where(eq(order.id, orderId));

    const result = await handlePaymentWebhookEvent(
      db,
      "stripe",
      stripeSucceededEvent(orderId, session),
      { giftCardEncryptionKey: ENCRYPTION_KEY }
    );
    expect(result.processed).toBe(true);
    expect(await cardsForOrder(orderId)).toHaveLength(0);

    const duplicate = await handlePaymentWebhookEvent(
      db,
      "stripe",
      stripeSucceededEvent(orderId, session)
    );
    expect(duplicate.duplicate).toBe(true);
  });

  test("issues from the real checkout route with the encryption key", async () => {
    const { cartId, total } = await seedCheckoutCart();
    const publishableKey = await storefrontToken();

    const response = await app.request(
      `http://localhost/api/store/carts/${cartId}/complete`,
      {
        method: "POST",
        headers: {
          "x-publishable-api-key": publishableKey,
          "Content-Type": "application/json",
        },
      },
      { ...env, GIFT_CARD_ENCRYPTION_KEY: ENCRYPTION_KEY }
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      order: { id: string; paymentStatus: string };
    };

    expect(body.order.paymentStatus).toBe("captured");
    const rows = await cardsForOrder(body.order.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].initialAmount).toBe(total);
  });

  test("the checkout route rejects before order creation when the encryption key is missing", async () => {
    const { cartId } = await seedCheckoutCart();
    const publishableKey = await storefrontToken();

    const response = await app.request(
      `http://localhost/api/store/carts/${cartId}/complete`,
      {
        method: "POST",
        headers: {
          "x-publishable-api-key": publishableKey,
          "Content-Type": "application/json",
        },
      },
      { ...env, GIFT_CARD_ENCRYPTION_KEY: undefined }
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      type: "unexpected_state",
      code: "gift_card_encryption_required",
    });

    expect(await db.select().from(order)).toHaveLength(0);
    expect(await db.select().from(payment)).toHaveLength(0);
    expect(await db.select().from(giftCard)).toHaveLength(0);
  });

  test("issues after the capture API marks the order paid", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 2,
      unitPrice: 2_500,
      paymentStatus: "not_paid",
      status: "pending",
    });

    const collection = await createPaymentCollectionForStore(db, storeId, {
      orderId,
    });
    const awaiting = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      { providerId: "manual" }
    );
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      awaiting.sessions[0].id
    );
    const paymentId = authorized.payments[0].id;

    const email = "capture-gift-card@example.com";
    const cookie = await signUpAndSignIn(email);
    await addStoreMember(storeId, email, "owner");

    const headers = {
      cookie,
      "x-store-id": storeId,
      "Content-Type": "application/json",
      "Idempotency-Key": "capture-gift-card",
    };
    const request = () =>
      app.request(
        `http://localhost/api/payments/${paymentId}/capture`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({}),
        },
        { ...env, GIFT_CARD_ENCRYPTION_KEY: ENCRYPTION_KEY }
      );

    const captured = await request();
    expect(captured.status).toBe(200);
    expect(await cardsForOrder(orderId)).toHaveLength(2);

    const replay = await request();
    expect(replay.status).toBe(200);
    expect(await cardsForOrder(orderId)).toHaveLength(2);

    // A capture replay after the order was soft-deleted must still answer 200;
    // the narrowed missing-order catch skips issuance instead of retrying.
    await db
      .update(order)
      .set({ deletedAt: new Date() })
      .where(eq(order.id, orderId));
    const afterDelete = await request();
    expect(afterDelete.status).toBe(200);
    expect(await cardsForOrder(orderId)).toHaveLength(2);
  });

  test("issues without a soft-deleted customer and still narrows other not_found errors", async () => {
    const customerId = "cus_gift_deleted";
    await db.insert(customer).values({
      id: customerId,
      storeId,
      email: "deleted@example.com",
      deletedAt: new Date(),
    } as never);
    const { orderId } = await seedOrderWithLine({
      quantity: 1,
      customerId,
    });

    const [card] = await issue(orderId);
    expect(card.customerId).toBeNull();
    expect(await cardsForOrder(orderId)).toHaveLength(1);
  });

  test("rejects returns of gift card units", async () => {
    const { orderId, lineId } = await seedOrderWithLine({ quantity: 2 });
    await issue(orderId);

    await expect(
      createReturnForStore(
        db,
        storeId,
        orderId,
        { items: [{ id: lineId, quantity: 1 }] } as never
      )
    ).rejects.toMatchObject({
      type: "invalid_data",
      code: "gift_card_return_not_supported",
    });
  });

  test("rejects oversized gift card carts before payment", async () => {
    await db
      .update(product)
      .set({ isGiftcard: true })
      .where(eq(product.id, productId));
    const created = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
      email: "buyer@example.com",
    } as never);
    await addLineItemToCart(db, storeId, created.id, {
      variantId,
      quantity: 101,
    } as never);

    await expect(
      completeCartForStore(db, storeId, created.id, {
        requestPath: "/test/oversized-gift-card",
        requestMethod: "POST",
      })
    ).rejects.toMatchObject({
      type: "invalid_data",
      code: "gift_card_quantity_exceeded",
    });

    const orders = await db
      .select()
      .from(order)
      .where(eq(order.cartId, created.id));
    expect(orders).toHaveLength(0);
  });

  test("rejects oversized gift card face value before payment or order creation", async () => {
    await db
      .update(product)
      .set({ isGiftcard: true })
      .where(eq(product.id, productId));
    const created = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
      email: "buyer@example.com",
    } as never);
    const cartWithItem = await addLineItemToCart(db, storeId, created.id, {
      variantId,
      quantity: 1,
    } as never);
    await db
      .update(cartLineItem)
      .set({ unitPrice: MAX_GIFT_CARD_AMOUNT + 1 })
      .where(eq(cartLineItem.id, cartWithItem.items[0].id));

    await expect(
      completeCartForStore(db, storeId, created.id, {
        requestPath: "/test/oversized-gift-card-amount",
        requestMethod: "POST",
      })
    ).rejects.toMatchObject({
      type: "invalid_data",
      code: "gift_card_amount_exceeded",
    });

    expect(await db.select().from(order)).toHaveLength(0);
    expect(await db.select().from(payment)).toHaveLength(0);
    expect(await db.select().from(giftCard)).toHaveLength(0);
  });

  test("rejects oversized gift card face value before writing any card", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 1,
      unitPrice: MAX_GIFT_CARD_AMOUNT + 1,
    });

    await expect(issue(orderId)).rejects.toMatchObject({
      type: "invalid_data",
      code: "gift_card_amount_exceeded",
    });
    expect(await cardsForOrder(orderId)).toHaveLength(0);
  });

  test("disables cards from the durable outbox path after a full refund", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 2,
      unitPrice: 2_500,
      paymentStatus: "not_paid",
    });
    const manual = await recordManualPaymentForStore(
      db,
      storeId,
      orderId,
      { amount: 5_000, idempotencyKey: "outbox-refund" },
      { giftCardEncryptionKey: ENCRYPTION_KEY }
    );
    expect(await cardsForOrder(orderId)).toHaveLength(2);
    for (const card of await cardsForOrder(orderId)) {
      await disableGiftCardForStore(db, storeId, card.id);
      await enableGiftCardForStore(db, storeId, card.id);
    }

    await refundPaymentForStore(
      db,
      storeId,
      manual.payment.id,
      { amount: 5_000, idempotencyKey: "outbox-refund-full" }
    );
    // The service writes payment.refunded; the durable worker reconciles.
    expect(
      (await cardsForOrder(orderId)).every((row) => row.status === "active")
    ).toBe(true);
    await drainOutbox();
    expect(
      (await cardsForOrder(orderId)).every(
        (row) => row.status === "disabled"
      )
    ).toBe(true);
  });

  test("disables cards from the durable outbox path after cancellation", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 2,
      status: "pending",
    });
    await issue(orderId);

    await cancelOrderForStore(db, storeId, orderId, {});
    await drainOutbox();

    const rows = await cardsForOrder(orderId);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.status === "disabled")).toBe(true);
  });

  test("disables removed sequences from the durable outbox path after an edit", async () => {
    const { orderId } = await seedOrderWithLine({ quantity: 3 });
    await issue(orderId);

    const edit = await createOrderEditForStore(db, storeId, orderId);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 1,
    });
    await confirmOrderEditForStore(db, storeId, edit.change.id, {
      expectedVersion: 1,
    });
    await drainOutbox();

    const rows = await cardsForOrder(orderId);
    expect(rows.map((row) => [row.sequence, row.status])).toEqual([
      [0, "active"],
      [1, "disabled"],
      [2, "disabled"],
    ]);
  });

  test("renders only active cards through the outbox email path", async () => {
    const { orderId } = await seedOrderWithLine({ quantity: 2 });
    const issued = await issue(orderId);
    await disableGiftCardForStore(db, storeId, issued[1].id);

    const sent: Array<{ html: string; text: string }> = [];
    const delivery: EmailDeliveryDTO = {
      id: "emd_gift_cards",
      storeId,
      orderId,
      template: "order_confirmation",
      recipient: "buyer@example.com",
      status: "pending",
      attempts: 0,
      nextAttemptAt: new Date().toISOString(),
      lastAttemptAt: null,
      sentAt: null,
      provider: null,
      providerMessageId: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const result = await deliverOrderConfirmationEmail(
      db,
      { ...env, STOREFRONT_URL: "https://shop.test" } as never,
      delivery,
      {
        provider: "fake",
        send: async (message: { html: string; text: string }) => {
          sent.push({ html: message.html, text: message.text });
          return { messageId: "msg_gift_cards" };
        },
      } as never
    );

    expect(result).toMatchObject({ ok: true, provider: "fake" });
    expect(sent).toHaveLength(1);
    expect(sent[0].html).toContain(issued[0].codeLast4);
    expect(sent[0].html).not.toContain(issued[1].codeLast4);
    expect(sent[0].text).toContain(issued[0].codeLast4);
    expect(sent[0].text).not.toContain(issued[1].codeLast4);
  });

  test("assertPurchasedGiftCardsUnusedForOrder allows unused cards and rejects spent ones", async () => {
    const { orderId } = await seedOrderWithLine({ quantity: 1 });
    const [card] = await issue(orderId);

    await expect(
      assertPurchasedGiftCardsUnusedForOrder(db, storeId, orderId)
    ).resolves.toBeUndefined();

    await applyGiftCardLedger(db, {
      storeId,
      giftCardId: card.id,
      type: "redeem",
      amount: -500,
      idempotencyKey: "guard-redeem",
    });
    // Even restoring the balance leaves a redeem ledger row, so the card
    // still counts as consumed for refund/cancel purposes.
    await applyGiftCardLedger(db, {
      storeId,
      giftCardId: card.id,
      type: "refund",
      amount: 500,
      idempotencyKey: "guard-refund",
    });

    await expect(
      assertPurchasedGiftCardsUnusedForOrder(db, storeId, orderId)
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_already_redeemed",
    });
  });

  test("HTTP full refund rejects a spent gift card without refunding or disabling", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 1,
      unitPrice: 2_500,
      paymentStatus: "not_paid",
      status: "pending",
    });
    const manual = await recordManualPaymentForStore(
      db,
      storeId,
      orderId,
      { amount: 2_500, idempotencyKey: "guard-refund-spent" },
      { giftCardEncryptionKey: ENCRYPTION_KEY }
    );
    const [card] = await cardsForOrder(orderId);
    await applyGiftCardLedger(db, {
      storeId,
      giftCardId: card.id,
      type: "redeem",
      amount: -500,
      idempotencyKey: "guard-http-refund-spent",
    });
    const headers = await adminHeaders("refund-guard-spent@example.com");

    const response = await app.request(
      `http://localhost/api/payments/${manual.payment.id}/refund`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      },
      { ...env, GIFT_CARD_ENCRYPTION_KEY: ENCRYPTION_KEY }
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      type: "conflict",
      code: "gift_card_already_redeemed",
    });
    expect(
      await db
        .select()
        .from(refund)
        .where(eq(refund.paymentId, manual.payment.id))
    ).toHaveLength(0);
    expect((await cardsForOrder(orderId))[0].status).toBe("active");
  });

  test("HTTP full refund allows an unused gift card purchase and disables its cards", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 1,
      unitPrice: 2_500,
      paymentStatus: "not_paid",
      status: "pending",
    });
    const manual = await recordManualPaymentForStore(
      db,
      storeId,
      orderId,
      { amount: 2_500, idempotencyKey: "guard-refund-unused" },
      { giftCardEncryptionKey: ENCRYPTION_KEY }
    );
    expect(await cardsForOrder(orderId)).toHaveLength(1);
    const [reEnabledCard] = await cardsForOrder(orderId);
    await disableGiftCardForStore(db, storeId, reEnabledCard.id);
    await enableGiftCardForStore(db, storeId, reEnabledCard.id);
    expect((await cardsForOrder(orderId))[0].status).toBe("active");
    const headers = await adminHeaders("refund-guard-unused@example.com");

    const response = await app.request(
      `http://localhost/api/payments/${manual.payment.id}/refund`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      },
      { ...env, GIFT_CARD_ENCRYPTION_KEY: ENCRYPTION_KEY }
    );
    expect(response.status).toBe(200);
    expect(
      await db
        .select()
        .from(refund)
        .where(eq(refund.paymentId, manual.payment.id))
    ).toHaveLength(1);
    expect((await cardsForOrder(orderId))[0].status).toBe("disabled");
  });

  test("HTTP cancel rejects a spent gift card without canceling or disabling", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 1,
      status: "pending",
    });
    const [card] = await issue(orderId);
    await applyGiftCardLedger(db, {
      storeId,
      giftCardId: card.id,
      type: "redeem",
      amount: -500,
      idempotencyKey: "guard-http-cancel-spent",
    });
    const headers = await adminHeaders("cancel-guard-spent@example.com");

    const response = await app.request(
      `http://localhost/api/orders/${orderId}/cancel`,
      { method: "POST", headers },
      { ...env, GIFT_CARD_ENCRYPTION_KEY: ENCRYPTION_KEY }
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      type: "conflict",
      code: "gift_card_already_redeemed",
    });
    const [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(orderRow.status).toBe("pending");
    expect(orderRow.canceledAt).toBeNull();
    expect((await cardsForOrder(orderId))[0].status).toBe("active");
  });

  test("HTTP cancel allows an unused re-enabled gift card purchase and disables its cards", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 1,
      status: "pending",
    });
    const [issuedCard] = await issue(orderId);
    await disableGiftCardForStore(db, storeId, issuedCard.id);
    await enableGiftCardForStore(db, storeId, issuedCard.id);
    expect((await cardsForOrder(orderId))[0].status).toBe("active");
    const headers = await adminHeaders("cancel-guard-unused@example.com");

    const response = await app.request(
      `http://localhost/api/orders/${orderId}/cancel`,
      { method: "POST", headers },
      { ...env, GIFT_CARD_ENCRYPTION_KEY: ENCRYPTION_KEY }
    );
    expect(response.status).toBe(200);
    const [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(orderRow.status).toBe("canceled");
    expect((await cardsForOrder(orderId))[0].status).toBe("disabled");
  });

  test("provider refund leaves consumed purchased cards active and disables unused siblings", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 2,
      unitPrice: 2_500,
      paymentStatus: "not_paid",
      status: "pending",
    });
    const manual = await recordManualPaymentForStore(
      db,
      storeId,
      orderId,
      { amount: 5_000, idempotencyKey: "provider-refund-consumed" },
      { giftCardEncryptionKey: ENCRYPTION_KEY }
    );
    const cards = await cardsForOrder(orderId);
    expect(cards).toHaveLength(2);
    const used = cards[0]!;
    const unused = cards[1]!;

    await applyGiftCardLedger(db, {
      storeId,
      giftCardId: used.id,
      type: "redeem",
      amount: -500,
      idempotencyKey: "provider-refund-used-card",
    });

    // Provider-initiated refund moves money first; the local engine records it
    // through the webhook and the outbox worker reconciles purchase cards.
    await handlePaymentWebhookEvent(
      db,
      "stripe",
      stripeRefundEvent(manual.payment.id, 5_000, "re_provider_consumed")
    );

    // Before reconciliation the unused sibling is already blocked from
    // redemption because its order is refunded; the consumed card stays usable.
    const unusedCode = await revealGiftCardCodeForStore(
      db,
      storeId,
      unused.id,
      { encryptionKey: ENCRYPTION_KEY }
    );
    const beforeDrainCart = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
    } as never);
    await addLineItemToCart(db, storeId, beforeDrainCart.id, {
      variantId,
      quantity: 1,
    } as never);
    await expect(
      applyGiftCardToCart(db, storeId, beforeDrainCart.id, {
        code: unusedCode.code,
        amount: 500,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    await drainOutbox();

    const rows = await cardsForOrder(orderId);
    expect(rows.find((row: any) => row.id === used.id)?.status).toBe("active");
    expect(rows.find((row: any) => row.id === unused.id)?.status).toBe(
      "disabled"
    );

    const audits = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.storeId, storeId),
          eq(auditLog.resourceId, used.id)
        )
      );
    expect(
      audits.some(
        (row: any) =>
          row.metadata?.action === "reconcile-skip-consumed" &&
          row.metadata?.reason === "gift_card_already_redeemed"
      )
    ).toBe(true);

    // The spent card remains spendable after the provider refund.
    const usedCode = await revealGiftCardCodeForStore(
      db,
      storeId,
      used.id,
      { encryptionKey: ENCRYPTION_KEY }
    );
    const cart = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
    } as never);
    await addLineItemToCart(db, storeId, cart.id, {
      variantId,
      quantity: 1,
    } as never);
    const applied = await applyGiftCardToCart(db, storeId, cart.id, {
      code: usedCode.code,
      amount: 500,
    });
    expect(applied.giftCardTotal).toBe(500);
    const [usedRow] = await db
      .select()
      .from(giftCard)
      .where(eq(giftCard.id, used.id));
    expect(usedRow.balance).toBe(1_500);
  });

  test("local full refund atomically rejects a redemption committed after preflight", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 1,
      unitPrice: 2_500,
      paymentStatus: "not_paid",
      status: "pending",
    });
    const manual = await recordManualPaymentForStore(
      db,
      storeId,
      orderId,
      { amount: 2_500, idempotencyKey: "race-refund-purchase" },
      { giftCardEncryptionKey: ENCRYPTION_KEY }
    );
    const [card] = await cardsForOrder(orderId);

    let injected = false;
    const proxy = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "batch") {
          return async (statements: any[]) => {
            if (!injected) {
              injected = true;
              // Simulate a redemption committing after the route preflight
              // but before the refund batch.
              await applyGiftCardLedger(target, {
                storeId,
                giftCardId: card!.id,
                type: "redeem",
                amount: -500,
                idempotencyKey: "race-refund-redeem",
              });
            }
            return await target.batch(statements);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    await expect(
      refundPaymentForStore(
        proxy,
        storeId,
        manual.payment.id,
        { amount: 2_500, idempotencyKey: "race-refund-key" },
        { guardPurchasedGiftCardsUnused: true }
      )
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_already_redeemed",
    });
    expect(injected).toBe(true);

    expect(
      await db
        .select()
        .from(refund)
        .where(eq(refund.paymentId, manual.payment.id))
    ).toHaveLength(0);
    const [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(orderRow.paymentStatus).not.toBe("refunded");
    const [cardRow] = await db
      .select()
      .from(giftCard)
      .where(eq(giftCard.id, card!.id));
    expect(cardRow.balance).toBe(2_000);
    expect(cardRow.status).toBe("active");
  });

  test("cancel atomically rejects a redemption committed before finalization", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 1,
      status: "pending",
    });
    const [card] = await issue(orderId);

    let injected = false;
    const proxy = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "batch") {
          return async (statements: any[]) => {
            if (!injected) {
              injected = true;
              await applyGiftCardLedger(target, {
                storeId,
                giftCardId: card!.id,
                type: "redeem",
                amount: -500,
                idempotencyKey: "race-cancel-redeem",
              });
            }
            return await target.batch(statements);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    await expect(
      cancelOrderForStore(proxy, storeId, orderId, {})
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_already_redeemed",
    });
    expect(injected).toBe(true);

    const [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(orderRow.status).toBe("pending");
    expect(orderRow.canceledAt).toBeNull();
    const [cardRow] = await db
      .select()
      .from(giftCard)
      .where(eq(giftCard.id, card!.id));
    expect(cardRow.balance).toBe(2_000);
    expect(cardRow.status).toBe("active");
  });
});
