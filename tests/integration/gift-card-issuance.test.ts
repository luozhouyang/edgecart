import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import app from "../../apps/edgecart/src/server/app.ts";
import {
  addLineItemToCart,
  authorizePaymentSessionForStore,
  cart,
  completeCartForStore,
  createCartForStore,
  createPaymentCollectionForStore,
  createPaymentSessionForStore,
  giftCard,
  giftCardTransaction,
  handlePaymentWebhookEvent,
  issueGiftCardsForOrder,
  listGiftCardsForOrder,
  order,
  orderItem,
  orderLineItem,
  orderLineItemAdjustment,
  paymentCollection,
  paymentSession,
  product,
  reconcileGiftCardsForOrder,
  recordManualPaymentForStore,
  revealGiftCardCodeForStore,
  store,
  type PaymentWebhookEvent,
} from "../../packages/commerce/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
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
    // The largest-remainder method gives the extra minor unit to sequence 0.
    expect(cards.map((card) => card.initialAmount)).toEqual([
      834, 833, 833,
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

  test("uses face value for tax-inclusive lines", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 1,
      unitPrice: 2_500,
      adjustments: [500],
      isTaxInclusive: true,
    });

    const [card] = await issue(orderId);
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

  test("issues cards from a Stripe payment_intent.succeeded webhook once", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 2,
      unitPrice: 2_500,
      paymentStatus: "not_paid",
      status: "pending",
    });
    const session = await seedStripeSession(orderId, 5_000);

    const first = await handlePaymentWebhookEvent(
      db,
      "stripe",
      stripeSucceededEvent(orderId, session, { amount: 5_000 }),
      { giftCardEncryptionKey: ENCRYPTION_KEY }
    );
    expect(first.processed).toBe(true);
    expect(await cardsForOrder(orderId)).toHaveLength(2);

    const duplicate = await handlePaymentWebhookEvent(
      db,
      "stripe",
      stripeSucceededEvent(orderId, session, { amount: 5_000 })
    );
    expect(duplicate.duplicate).toBe(true);

    // A retry under a different event id must not create another pair.
    await handlePaymentWebhookEvent(
      db,
      "stripe",
      stripeSucceededEvent(orderId, session, {
        eventId: "evt_gift_retry",
        amount: 5_000,
      })
    );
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

  test("issues from checkout through the afterCompletion hook", async () => {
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
    const collection = await createPaymentCollectionForStore(
      db,
      storeId,
      { cartId: created.id }
    );
    await db
      .update(paymentCollection)
      .set({
        authorizedAmount: withItem.total,
        capturedAmount: withItem.total,
        status: "completed",
      })
      .where(eq(paymentCollection.id, collection.id));

    const completed = await completeCartForStore(
      db,
      storeId,
      created.id,
      {
        requestPath: "/test/checkout",
        requestMethod: "POST",
        afterCompletion: async (order) => {
          await issueGiftCardsForOrder(db, storeId, order.id, {
            encryptionKey: ENCRYPTION_KEY,
          });
        },
      }
    );

    expect(completed.paymentStatus).toBe("captured");
    const rows = await cardsForOrder(completed.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].initialAmount).toBe(5_000);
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
  });
});
