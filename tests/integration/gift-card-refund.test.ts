import { beforeEach, describe, expect, test } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  addLineItemToCart,
  applyGiftCardToCart,
  capture,
  cart as cartTable,
  cartLineItem,
  completeCartForStore,
  createCartForStore,
  createPaymentCollectionForStore,
  disableGiftCardForStore,
  enableGiftCardForStore,
  generateGiftCardCode,
  getCartForStore,
  giftCard,
  giftCardTransaction,
  hashGiftCardCode,
  ID_PREFIX,
  newId,
  normalizeGiftCardCode,
  order,
  orderLineItem,
  orderReturn,
  outboxEvent,
  payment,
  paymentCollection,
  recordManualPaymentForStore,
  refund,
  refundGiftCardPayment,
  refundPaymentForStore,
  removeGiftCardFromCart,
  store,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

const CARD_AMOUNT = 2_000;

let db: any;
let storeId = "";
let cartId = "";
let variantId = "";
let cardId = "";
let code = "";

async function seedGiftCard(
  database: any,
  targetStoreId: string,
  amount: number,
  currencyCode = "usd"
) {
  const giftCardCode = generateGiftCardCode();
  const id = newId(ID_PREFIX.giftCard);
  await database.batch([
    database.insert(giftCard).values({
      id,
      storeId: targetStoreId,
      codeHash: await hashGiftCardCode(giftCardCode, targetStoreId),
      codeLast4: normalizeGiftCardCode(giftCardCode).slice(-4),
      currencyCode,
      initialAmount: amount,
      balance: amount,
    }),
    database.insert(giftCardTransaction).values({
      id: newId(ID_PREFIX.giftCardTransaction),
      storeId: targetStoreId,
      giftCardId: id,
      type: "issue",
      amount,
      balanceAfter: amount,
    }),
  ]);
  return { id, code: giftCardCode };
}

async function readCard(id: string) {
  const [row] = await db.select().from(giftCard).where(eq(giftCard.id, id));
  return row;
}

async function readCollection() {
  const [row] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        eq(paymentCollection.cartId, cartId)
      )
    );
  return row;
}

async function readRefunds(paymentId: string) {
  return await db
    .select()
    .from(refund)
    .where(
      and(eq(refund.storeId, storeId), eq(refund.paymentId, paymentId))
    );
}

async function applyGiftCard(amount = 1_500) {
  return await applyGiftCardToCart(db, storeId, cartId, { code, amount });
}

/**
 * Fixture for a completed checkout: links the cart's collection to an order
 * and marks the cart completed, which is required before a gift-card refund.
 */
async function completeOrder(orderId = newId(ID_PREFIX.order), displayId = 100) {
  const collection = await readCollection();
  await db.batch([
    db.insert(order).values({
      id: orderId,
      storeId,
      cartId,
      displayId,
      currencyCode: "usd",
    }),
    db.insert(orderLineItem).values({
      id: newId(ID_PREFIX.orderLineItem),
      storeId,
      orderId,
      title: "Test product",
      quantity: 1,
      unitPrice: 5_000,
      requiresShipping: false,
    }),
    db
      .update(paymentCollection)
      .set({ orderId })
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.id, collection.id)
        )
      ),
    db
      .update(cartTable)
      .set({ completedAt: new Date() })
      .where(
        and(eq(cartTable.storeId, storeId), eq(cartTable.id, cartId))
      ),
  ]);
  return orderId;
}

/**
 * Forces concurrent callers to finish their pre-reads before either D1 batch
 * runs, so a read-read-write-write race is reproduced deterministically.
 */
function deferBatches(database: any, expected: number) {
  let arrivals = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return new Proxy(database, {
    get(target, property, receiver) {
      if (property === "batch") {
        return async (statements: any[]) => {
          arrivals += 1;
          if (arrivals >= expected) {
            release();
          }
          await gate;
          return await target.batch(statements);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  variantId = seeded.variantId;

  const cart = await createCartForStore(db, storeId, [], {
    currencyCode: "usd",
  } as never);
  cartId = cart.id;
  await addLineItemToCart(db, storeId, cartId, {
    variantId: seeded.variantId,
    quantity: 1,
  } as never);

  const card = await seedGiftCard(db, storeId, CARD_AMOUNT);
  cardId = card.id;
  code = card.code;
});

describe("gift card refunds", () => {
  test("refunds a gift card payment back to the same card", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
    await completeOrder();

    const result = await refundGiftCardPayment(
      db,
      storeId,
      paymentId,
      500
    );

    expect(result.id).toMatch(/^ref/);
    expect(result.amount).toBe(500);
    // 2,000 issued - 1,500 redeemed + 500 refunded
    expect((await readCard(cardId)).balance).toBe(1_000);
    expect((await readCollection()).refundedAmount).toBe(500);

    const refunds = await readRefunds(paymentId);
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      amount: 500,
      status: "succeeded",
      reference: result.id,
      metadata: { provider: "gift_card" },
    });

    const ledger = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.giftCardId, cardId),
          eq(giftCardTransaction.type, "refund")
        )
      );
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      paymentId,
      amount: 500,
      balanceAfter: 1_000,
    });
  });

  test("refunds the full tender through the payment API and updates the order", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
    const orderId = await completeOrder("ord_gift_refund", 21);

    const collection = await refundPaymentForStore(db, storeId, paymentId, {
      amount: 1_500,
      idempotencyKey: "gift-refund-full",
    });

    expect(collection.refundedAmount).toBe(1_500);
    expect(collection.payments[0].refunds).toHaveLength(1);
    expect((await readCard(cardId)).balance).toBe(CARD_AMOUNT);

    const [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(orderRow.paymentStatus).toBe("refunded");

    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "payment.refunded")
        )
      );
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({
      payment_id: paymentId,
      amount: 1_500,
      total_refunded: 1_500,
      order_id: orderId,
    });

    const cardEvents = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "gift_card.refunded")
        )
      );
    expect(cardEvents).toHaveLength(1);
    expect(cardEvents[0]?.payload).toMatchObject({
      gift_card_id: cardId,
      payment_id: paymentId,
      amount: 1_500,
      reason: "payment_refund",
      balance_after: CARD_AMOUNT,
    });
  });

  test("allows partial refunds and rejects over-refunds", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
    await completeOrder();

    await refundGiftCardPayment(db, storeId, paymentId, 500);

    await expect(
      refundGiftCardPayment(db, storeId, paymentId, 1_001)
    ).rejects.toMatchObject({ type: "invalid_data" });
    await expect(
      refundGiftCardPayment(db, storeId, paymentId, 0)
    ).rejects.toMatchObject({ type: "invalid_data" });
    await expect(
      refundGiftCardPayment(db, storeId, paymentId, -500)
    ).rejects.toMatchObject({ type: "invalid_data" });
    await expect(
      refundGiftCardPayment(db, storeId, paymentId, 500.5)
    ).rejects.toMatchObject({ type: "invalid_data" });

    expect((await readCard(cardId)).balance).toBe(1_000);
    expect(await readRefunds(paymentId)).toHaveLength(1);
    expect((await readCollection()).refundedAmount).toBe(500);

    await refundGiftCardPayment(db, storeId, paymentId, 1_000);
    expect((await readCard(cardId)).balance).toBe(CARD_AMOUNT);
    expect((await readCollection()).refundedAmount).toBe(1_500);

    await expect(
      refundPaymentForStore(db, storeId, paymentId, {
        amount: 1,
        idempotencyKey: "gift-refund-after-full",
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("rejects a refund to a disabled card", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
    await completeOrder();

    await disableGiftCardForStore(db, storeId, cardId);

    await expect(
      refundGiftCardPayment(db, storeId, paymentId, 500)
    ).rejects.toMatchObject({
      type: "invalid_data",
      message: expect.stringContaining("Enable the gift card"),
    });

    expect((await readCard(cardId)).balance).toBe(500);
    expect(await readRefunds(paymentId)).toHaveLength(0);
    expect((await readCollection()).refundedAmount).toBe(0);

    // Enabling the card makes the same refund possible; the policy only
    // prevents silently trapping the money on a card nobody can spend.
    await enableGiftCardForStore(db, storeId, cardId);
    await refundGiftCardPayment(db, storeId, paymentId, 500);
    expect((await readCard(cardId)).balance).toBe(1_000);
  });

  test("replays an idempotent refund without crediting twice", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
    await completeOrder();
    const input = { amount: 500, idempotencyKey: "gift-refund-replay" };

    const first = await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      input
    );
    const second = await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      input
    );

    expect(first.refundedAmount).toBe(500);
    expect(second.refundedAmount).toBe(500);
    expect((await readCard(cardId)).balance).toBe(1_000);

    const refunds = await readRefunds(paymentId);
    expect(refunds).toHaveLength(1);

    // A direct delegate retry with the same key is a replay too.
    const replay = await refundGiftCardPayment(
      db,
      storeId,
      paymentId,
      500,
      { idempotencyKey: input.idempotencyKey }
    );
    expect(replay.id).toBe(refunds[0].id);
    expect(replay.amount).toBe(500);
    expect((await readCard(cardId)).balance).toBe(1_000);

    // The same key may not silently replay a different amount.
    await expect(
      refundGiftCardPayment(db, storeId, paymentId, 600, {
        idempotencyKey: input.idempotencyKey,
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "refund_amount_mismatch",
    });
    await expect(
      refundPaymentForStore(db, storeId, paymentId, {
        amount: 600,
        idempotencyKey: input.idempotencyKey,
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "refund_amount_mismatch",
    });
    expect((await readCard(cardId)).balance).toBe(1_000);

    const ledger = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.giftCardId, cardId),
          eq(giftCardTransaction.type, "refund")
        )
      );
    expect(ledger).toHaveLength(1);

    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "payment.refunded")
        )
      );
    expect(events).toHaveLength(1);
  });

  test("is store scoped for real payments and cards in another store", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
    await completeOrder();

    const otherStoreId = "str_other_gift_refund";
    await db.insert(store).values({
      id: otherStoreId,
      name: "Other store",
      handle: "other-store-gift-refund",
    });
    const otherCard = await seedGiftCard(db, otherStoreId, 1_500);
    const otherCollectionId = newId(ID_PREFIX.paymentCollection);
    const otherPaymentId = newId(ID_PREFIX.payment);
    const otherOrderId = newId(ID_PREFIX.order);
    const otherCartId = "cart_other_gift_refund";
    await db.batch([
      db.insert(cartTable).values({
        id: otherCartId,
        storeId: otherStoreId,
        currencyCode: "usd",
        completedAt: new Date(),
      }),
      db.insert(order).values({
        id: otherOrderId,
        storeId: otherStoreId,
        cartId: otherCartId,
        displayId: 201,
        currencyCode: "usd",
      }),
      db.insert(paymentCollection).values({
        id: otherCollectionId,
        storeId: otherStoreId,
        cartId: otherCartId,
        orderId: otherOrderId,
        currencyCode: "usd",
        amount: 1_500,
        authorizedAmount: 1_500,
        capturedAmount: 1_500,
        status: "partially_captured",
      }),
      db.insert(payment).values({
        id: otherPaymentId,
        storeId: otherStoreId,
        paymentCollectionId: otherCollectionId,
        amount: 1_500,
        currencyCode: "usd",
        providerId: "gift_card",
        metadata: { giftCardId: otherCard.id },
        capturedAt: new Date(),
      }),
      db.insert(capture).values({
        id: newId(ID_PREFIX.capture),
        storeId: otherStoreId,
        paymentId: otherPaymentId,
        amount: 1_500,
      }),
      // Mirror the redemption debit so the fixture card holds the unspent
      // 0 after paying 1,500.
      db
        .update(giftCard)
        .set({ balance: 0 })
        .where(
          and(
            eq(giftCard.storeId, otherStoreId),
            eq(giftCard.id, otherCard.id)
          )
        ),
    ]);

    // A real payment that belongs to another store is invisible here.
    await expect(
      refundGiftCardPayment(db, storeId, otherPaymentId, 500)
    ).rejects.toMatchObject({ type: "not_found" });
    expect((await readCard(otherCard.id)).balance).toBe(0);

    // The same payment refunds normally in its own store.
    const refunded = await refundGiftCardPayment(
      db,
      otherStoreId,
      otherPaymentId,
      500
    );
    expect(refunded.amount).toBe(500);
    expect((await readCard(otherCard.id)).balance).toBe(500);
    expect((await readCard(cardId)).balance).toBe(500);

    // A card id smuggled into this store's payment metadata is still scoped
    // to its own store.
    const collection = await readCollection();
    const crossCardPaymentId = newId(ID_PREFIX.payment);
    await db.batch([
      db.insert(payment).values({
        id: crossCardPaymentId,
        storeId,
        paymentCollectionId: collection.id,
        amount: 100,
        currencyCode: "usd",
        providerId: "gift_card",
        metadata: { giftCardId: otherCard.id },
        capturedAt: new Date(),
      }),
      db.insert(capture).values({
        id: newId(ID_PREFIX.capture),
        storeId,
        paymentId: crossCardPaymentId,
        amount: 100,
      }),
    ]);
    await expect(
      refundGiftCardPayment(db, storeId, crossCardPaymentId, 50)
    ).rejects.toMatchObject({ type: "not_found" });
    expect((await readCard(otherCard.id)).balance).toBe(500);

    expect(await readRefunds(paymentId)).toHaveLength(0);
    expect((await readCollection()).refundedAmount).toBe(0);
  });

  test("credits an expired card, extends expiry, and the refund is redeemable", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
    await completeOrder();
    const expiredAt = new Date(Date.now() - 60_000);
    await db
      .update(giftCard)
      .set({ expiresAt: expiredAt })
      .where(
        and(eq(giftCard.storeId, storeId), eq(giftCard.id, cardId))
      );

    const beforeRefund = Date.now();
    await refundGiftCardPayment(db, storeId, paymentId, 500);

    const card = await readCard(cardId);
    expect(card.balance).toBe(1_000);
    expect(card.expiresAt).not.toBeNull();
    expect(card.expiresAt.getTime()).toBeGreaterThan(beforeRefund);
    // Deterministic policy: one year from the refund timestamp.
    expect(card.expiresAt.getTime()).toBeGreaterThanOrEqual(
      beforeRefund + 365 * 24 * 60 * 60 * 1_000
    );
    expect(await readRefunds(paymentId)).toHaveLength(1);
    const expiryLedger = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.giftCardId, cardId),
          eq(giftCardTransaction.type, "extend_expiry")
        )
      );
    expect(expiryLedger).toHaveLength(1);

    // The returned balance is immediately usable in a fresh cart.
    const otherCart = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
    } as never);
    await addLineItemToCart(db, storeId, otherCart.id, {
      variantId,
      quantity: 1,
    } as never);
    const applied = await applyGiftCardToCart(db, storeId, otherCart.id, {
      code,
      amount: 500,
    });
    expect(applied.giftCardTotal).toBe(500);
    expect((await readCard(cardId)).balance).toBe(500);
  });

  test("removing a partially refunded tender credits only the unrefunded portion", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;

    // Mixed collection: the gift card plus other captured funds.
    const collectionBefore = await readCollection();
    const manualPaymentId = newId(ID_PREFIX.payment);
    await db.batch([
      db.insert(payment).values({
        id: manualPaymentId,
        storeId,
        paymentCollectionId: collectionBefore.id,
        amount: 3_500,
        currencyCode: "usd",
        providerId: "manual",
        capturedAt: new Date(),
      }),
      db.insert(capture).values({
        id: newId(ID_PREFIX.capture),
        storeId,
        paymentId: manualPaymentId,
        amount: 3_500,
      }),
      db.update(paymentCollection).set({
        authorizedAmount: sql`${paymentCollection.authorizedAmount} + 3500`,
        capturedAmount: sql`${paymentCollection.capturedAmount} + 3500`,
      }).where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.id, collectionBefore.id)
        )
      ),
    ]);

    // Defense in depth: open-cart refunds are rejected, so seed the
    // legacy/raced state where a succeeded 500 refund already credited the
    // card (500 applied -> 500 left -> 1,000 after the refund).
    const refundId = newId(ID_PREFIX.refund);
    await db.batch([
      db.insert(refund).values({
        id: refundId,
        storeId,
        paymentId,
        amount: 500,
        reference: refundId,
        status: "succeeded",
        metadata: { provider: "gift_card" },
      }),
      db
        .update(giftCard)
        .set({ balance: sql`${giftCard.balance} + 500` })
        .where(and(eq(giftCard.storeId, storeId), eq(giftCard.id, cardId))),
      db.insert(giftCardTransaction).values({
        id: newId(ID_PREFIX.giftCardTransaction),
        storeId,
        giftCardId: cardId,
        paymentId,
        type: "refund",
        amount: 500,
        balanceAfter: 1_000,
        idempotencyKey: "seed-partial-refund",
        metadata: { provider: "gift_card" },
      }),
      db
        .update(paymentCollection)
        .set({
          refundedAmount: sql`${paymentCollection.refundedAmount} + 500`,
        })
        .where(
          and(
            eq(paymentCollection.storeId, storeId),
            eq(paymentCollection.id, collectionBefore.id)
          )
        ),
    ]);
    expect((await readCard(cardId)).balance).toBe(1_000);

    await removeGiftCardFromCart(db, storeId, cartId, cardId);

    // Only the unrefunded 1,000 is credited: total restored = 2,000, not 2,500.
    expect((await readCard(cardId)).balance).toBe(2_000);
    const collection = await readCollection();
    expect(collection.refundedAmount).toBe(0);
    expect(collection.authorizedAmount).toBe(3_500);
    expect(collection.capturedAmount).toBe(3_500);
    expect(collection.status).toBe("partially_captured");
    const [paymentRow] = await db
      .select()
      .from(payment)
      .where(
        and(eq(payment.storeId, storeId), eq(payment.id, paymentId))
      );
    expect(paymentRow.canceledAt).not.toBeNull();
    expect((await getCartForStore(db, storeId, cartId)).giftCardTotal).toBe(
      0
    );
    const ledger = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.giftCardId, cardId),
          eq(giftCardTransaction.type, "refund")
        )
      );
    expect(ledger).toHaveLength(2);
    expect(ledger.map((row: any) => row.amount)).toEqual([500, 1_000]);
    expect(ledger[1].balanceAfter).toBe(2_000);

    // Repeating the removal is an idempotent no-op.
    await removeGiftCardFromCart(db, storeId, cartId, cardId);
    expect((await readCard(cardId)).balance).toBe(2_000);
    expect(collection.refundedAmount).toBe(0);
  });

  test("removing a fully refunded tender cancels it with zero credit", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
    const collectionBefore = await readCollection();

    // Seed a succeeded full refund: card restored to face value 2,000.
    const refundId = newId(ID_PREFIX.refund);
    await db.batch([
      db.insert(refund).values({
        id: refundId,
        storeId,
        paymentId,
        amount: 1_500,
        reference: refundId,
        status: "succeeded",
        metadata: { provider: "gift_card" },
      }),
      db
        .update(giftCard)
        .set({ balance: sql`${giftCard.balance} + 1500` })
        .where(and(eq(giftCard.storeId, storeId), eq(giftCard.id, cardId))),
      db.insert(giftCardTransaction).values({
        id: newId(ID_PREFIX.giftCardTransaction),
        storeId,
        giftCardId: cardId,
        paymentId,
        type: "refund",
        amount: 1_500,
        balanceAfter: 2_000,
        idempotencyKey: "seed-full-refund",
        metadata: { provider: "gift_card" },
      }),
      db
        .update(paymentCollection)
        .set({
          refundedAmount: sql`${paymentCollection.refundedAmount} + 1500`,
        })
        .where(
          and(
            eq(paymentCollection.storeId, storeId),
            eq(paymentCollection.id, collectionBefore.id)
          )
        ),
    ]);

    await removeGiftCardFromCart(db, storeId, cartId, cardId);

    // Full refund already credited the card: removal credits nothing more.
    expect((await readCard(cardId)).balance).toBe(2_000);
    const refundLedger = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.giftCardId, cardId),
          eq(giftCardTransaction.type, "refund")
        )
      );
    expect(refundLedger).toHaveLength(1);
    expect(refundLedger[0].amount).toBe(1_500);

    const collection = await readCollection();
    expect(collection.authorizedAmount).toBe(0);
    expect(collection.capturedAmount).toBe(0);
    expect(collection.refundedAmount).toBe(0);
    expect(collection.status).toBe("not_paid");
    const [paymentRow] = await db
      .select()
      .from(payment)
      .where(
        and(eq(payment.storeId, storeId), eq(payment.id, paymentId))
      );
    expect(paymentRow.canceledAt).not.toBeNull();
    expect((await getCartForStore(db, storeId, cartId)).giftCardTotal).toBe(
      0
    );
  });

  test("nets a refund that commits after removal pre-read and retries once", async () => {
    await applyGiftCard(1_500);
    const [giftPayment] = await db
      .select()
      .from(payment)
      .where(
        and(
          eq(payment.storeId, storeId),
          eq(payment.providerId, "gift_card")
        )
      );
    const paymentId = giftPayment.id;
    const collectionBefore = await readCollection();
    expect((await readCard(cardId)).balance).toBe(500);

    let injected = false;
    const proxy = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "batch") {
          return async (statements: any[]) => {
            if (!injected) {
              injected = true;
              // Simulate a refund committing after removal's pre-read but
              // before its D1 batch runs.
              const concurrentRefundId = newId(ID_PREFIX.refund);
              await target.batch([
                db.insert(refund).values({
                  id: concurrentRefundId,
                  storeId,
                  paymentId,
                  amount: 500,
                  reference: concurrentRefundId,
                  status: "succeeded",
                  metadata: { provider: "gift_card" },
                }),
                db
                  .update(giftCard)
                  .set({ balance: sql`${giftCard.balance} + 500` })
                  .where(
                    and(
                      eq(giftCard.storeId, storeId),
                      eq(giftCard.id, cardId)
                    )
                  ),
                db.insert(giftCardTransaction).values({
                  id: newId(ID_PREFIX.giftCardTransaction),
                  storeId,
                  giftCardId: cardId,
                  paymentId,
                  type: "refund",
                  amount: 500,
                  balanceAfter: 1_000,
                  idempotencyKey: "concurrent-partial-refund",
                  metadata: { provider: "gift_card" },
                }),
                db
                  .update(paymentCollection)
                  .set({
                    refundedAmount: sql`${paymentCollection.refundedAmount} + 500`,
                  })
                  .where(
                    and(
                      eq(paymentCollection.storeId, storeId),
                      eq(paymentCollection.id, collectionBefore.id)
                    )
                  ),
              ]);
            }
            return await target.batch(statements);
          };
        }
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    await removeGiftCardFromCart(proxy, storeId, cartId, cardId);

    expect(injected).toBe(true);
    // 500 left + 500 concurrent refund + 1,000 netted removal = 2,000 once.
    expect((await readCard(cardId)).balance).toBe(2_000);
    const collection = await readCollection();
    expect(collection.authorizedAmount).toBe(0);
    expect(collection.capturedAmount).toBe(0);
    expect(collection.refundedAmount).toBe(0);
    const refundLedger = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.giftCardId, cardId),
          eq(giftCardTransaction.type, "refund")
        )
      );
    expect(refundLedger).toHaveLength(2);
    expect(
      refundLedger
        .map((row: any) => row.amount as number)
        .sort((a: number, b: number) => a - b)
    ).toEqual([500, 1_000]);
  });

  test("rejects a non-gift-card payment", async () => {
    await applyGiftCard(1_500);
    const collection = await readCollection();
    const manualPaymentId = newId(ID_PREFIX.payment);
    await db.insert(payment).values({
      id: manualPaymentId,
      storeId,
      paymentCollectionId: collection.id,
      amount: 500,
      currencyCode: "usd",
      providerId: "manual",
      capturedAt: new Date(),
    });

    await expect(
      refundGiftCardPayment(db, storeId, manualPaymentId, 100)
    ).rejects.toMatchObject({
      type: "invalid_data",
      message: expect.stringContaining("not a gift card payment"),
    });
    expect(await readRefunds(manualPaymentId)).toHaveLength(0);
  });

  test("rejects a gift card payment without a usable card reference", async () => {
    await applyGiftCard(1_500);
    const collection = await readCollection();
    const missingId = newId(ID_PREFIX.payment);
    const invalidId = newId(ID_PREFIX.payment);
    await db.batch([
      db.insert(payment).values({
        id: missingId,
        storeId,
        paymentCollectionId: collection.id,
        amount: 100,
        currencyCode: "usd",
        providerId: "gift_card",
        metadata: {},
        capturedAt: new Date(),
      }),
      db.insert(payment).values({
        id: invalidId,
        storeId,
        paymentCollectionId: collection.id,
        amount: 100,
        currencyCode: "usd",
        providerId: "gift_card",
        metadata: { giftCardId: 123 },
        capturedAt: new Date(),
      }),
    ]);

    for (const id of [missingId, invalidId]) {
      await expect(
        refundGiftCardPayment(db, storeId, id, 50)
      ).rejects.toMatchObject({
        type: "invalid_data",
        message: expect.stringContaining("no gift card reference"),
      });
      expect(await readRefunds(id)).toHaveLength(0);
    }
  });

  test("marks a mixed collection partially refunded", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
    const collection = await readCollection();

    const manualPaymentId = newId(ID_PREFIX.payment);
    await db.batch([
      db.insert(payment).values({
        id: manualPaymentId,
        storeId,
        paymentCollectionId: collection.id,
        amount: 3_500,
        currencyCode: "usd",
        providerId: "manual",
        capturedAt: new Date(),
      }),
      db.insert(capture).values({
        id: newId(ID_PREFIX.capture),
        storeId,
        paymentId: manualPaymentId,
        amount: 3_500,
      }),
      db.update(paymentCollection).set({
        authorizedAmount: sql`${paymentCollection.authorizedAmount} + 3500`,
        capturedAmount: sql`${paymentCollection.capturedAmount} + 3500`,
      }).where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.id, collection.id)
        )
      ),
    ]);
    const orderId = await completeOrder("ord_mixed_refund", 23);

    const first = await refundPaymentForStore(db, storeId, paymentId, {
      amount: 500,
      idempotencyKey: "mixed-refund-1",
    });
    expect(first.refundedAmount).toBe(500);
    let [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(orderRow.paymentStatus).toBe("partially_refunded");

    const second = await refundPaymentForStore(db, storeId, paymentId, {
      amount: 1_000,
      idempotencyKey: "mixed-refund-2",
    });
    expect(second.refundedAmount).toBe(1_500);
    [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(orderRow.paymentStatus).toBe("partially_refunded");
    expect((await readCard(cardId)).balance).toBe(2_000);
  });

  test("rejects a refund for a removed gift card tender", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;

    await removeGiftCardFromCart(db, storeId, cartId, cardId);
    expect((await readCard(cardId)).balance).toBe(CARD_AMOUNT);

    // Removal already credited the card; refunding the canceled tender
    // would double-credit it.
    await expect(
      refundGiftCardPayment(db, storeId, paymentId, 500)
    ).rejects.toMatchObject({ type: "conflict" });
    await expect(
      refundPaymentForStore(db, storeId, paymentId, {
        amount: 500,
        idempotencyKey: "gift-refund-removed",
      })
    ).rejects.toMatchObject({ type: "conflict" });

    expect((await readCard(cardId)).balance).toBe(CARD_AMOUNT);
    expect(await readRefunds(paymentId)).toHaveLength(0);
    expect((await readCollection()).refundedAmount).toBe(0);
  });

  test("runs return bookkeeping in the same batch as the refund", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;

    const orderId = await completeOrder("ord_gift_return", 22);
    await db.insert(orderReturn).values({
      id: "ret_gift_refund",
      storeId,
      orderId,
      status: "received",
    });

    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      {
        amount: 500,
        idempotencyKey: "return:ret_gift_refund",
        metadata: { return_id: "ret_gift_refund" },
      },
      {
        extraStatements: (context) => [
          db
            .update(orderReturn)
            .set({
              refundAmount: sql`${orderReturn.refundAmount} + ${context.amount}`,
              refundedAt: new Date(),
            })
            .where(
              and(
                eq(orderReturn.id, "ret_gift_refund"),
                eq(orderReturn.storeId, storeId)
              )
            ),
        ],
      }
    );

    const [returnRow] = await db
      .select()
      .from(orderReturn)
      .where(eq(orderReturn.id, "ret_gift_refund"));
    expect(returnRow.refundAmount).toBe(500);
    expect(returnRow.refundedAt).not.toBeNull();
    expect((await readCard(cardId)).balance).toBe(1_000);
  });

  test("concurrent equal refunds after the same pre-read both credit the card", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
    await completeOrder();
    const gated = deferBatches(db, 2);

    const results = await Promise.allSettled([
      refundGiftCardPayment(gated, storeId, paymentId, 500),
      refundGiftCardPayment(gated, storeId, paymentId, 500),
    ]);
    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "fulfilled",
    ]);

    // 500 left after redemption + 500 + 500 credited.
    expect((await readCard(cardId)).balance).toBe(1_500);
    expect((await readCollection()).refundedAmount).toBe(1_000);
    expect(await readRefunds(paymentId)).toHaveLength(2);

    // Each event reports the live running total after its own collection
    // update in the same batch, not the shared stale pre-read.
    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "payment.refunded")
        )
      );
    expect(events).toHaveLength(2);
    expect(
      events
        .map(
          (row: any) =>
            (row.payload as { total_refunded: number }).total_refunded
        )
        .sort((a: number, b: number) => a - b)
    ).toEqual([500, 1_000]);

    const ledger = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.giftCardId, cardId),
          eq(giftCardTransaction.type, "refund")
        )
      );
    expect(ledger).toHaveLength(2);
    expect(
      ledger
        .map((row: any) => row.balanceAfter as number)
        .sort((a: number, b: number) => a - b)
    ).toEqual([1_000, 1_500]);
  });

  test("concurrent equal debits after the same pre-read both charge the card", async () => {
    const second = await seedGiftCard(db, storeId, 1_000);
    const otherCart = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
    } as never);
    await addLineItemToCart(db, storeId, otherCart.id, {
      variantId,
      quantity: 1,
    } as never);
    await createPaymentCollectionForStore(db, storeId, { cartId });
    await createPaymentCollectionForStore(db, storeId, {
      cartId: otherCart.id,
    });
    const gated = deferBatches(db, 2);

    const results = await Promise.allSettled([
      applyGiftCardToCart(gated, storeId, cartId, {
        code: second.code,
        amount: 500,
      }),
      applyGiftCardToCart(gated, storeId, otherCart.id, {
        code: second.code,
        amount: 500,
      }),
    ]);
    expect(results.every((result) => result.status === "fulfilled")).toBe(
      true
    );

    expect((await readCard(second.id)).balance).toBe(0);
    expect(
      (await getCartForStore(db, storeId, cartId)).giftCardTotal
    ).toBe(500);
    expect(
      (await getCartForStore(db, storeId, otherCart.id)).giftCardTotal
    ).toBe(500);

    const collection = await readCollection();
    expect(collection.authorizedAmount).toBe(500);
    expect(collection.capturedAmount).toBe(500);

    const ledger = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.giftCardId, second.id),
          eq(giftCardTransaction.type, "redeem")
        )
      );
    expect(ledger).toHaveLength(2);
    expect(
      ledger
        .map((row: any) => row.balanceAfter as number)
        .sort((a: number, b: number) => a - b)
    ).toEqual([0, 500]);
  });

  test("concurrent removals after the same pre-read credit both carts exactly once", async () => {
    const otherCart = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
    } as never);
    await addLineItemToCart(db, storeId, otherCart.id, {
      variantId,
      quantity: 1,
    } as never);

    await applyGiftCardToCart(db, storeId, cartId, { code, amount: 1_000 });
    await applyGiftCardToCart(db, storeId, otherCart.id, {
      code,
      amount: 1_000,
    });
    expect((await readCard(cardId)).balance).toBe(0);

    const gated = deferBatches(db, 2);
    const results = await Promise.allSettled([
      removeGiftCardFromCart(gated, storeId, cartId, cardId),
      removeGiftCardFromCart(gated, storeId, otherCart.id, cardId),
    ]);
    expect(results.every((result) => result.status === "fulfilled")).toBe(
      true
    );

    expect((await readCard(cardId)).balance).toBe(2_000);
    expect((await getCartForStore(db, storeId, cartId)).giftCardTotal).toBe(
      0
    );
    expect(
      (await getCartForStore(db, storeId, otherCart.id)).giftCardTotal
    ).toBe(0);

    const collection = await readCollection();
    expect(collection.authorizedAmount).toBe(0);
    expect(collection.capturedAmount).toBe(0);

    const ledger = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.giftCardId, cardId),
          eq(giftCardTransaction.type, "refund")
        )
      );
    expect(ledger).toHaveLength(2);
    expect(ledger.map((row: any) => row.amount)).toEqual([1_000, 1_000]);
    expect(
      ledger
        .map((row: any) => row.balanceAfter as number)
        .sort((a: number, b: number) => a - b)
    ).toEqual([1_000, 2_000]);
  });

  test("open-cart refund loses to removal on a mixed collection", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;

    // Mixed collection: the gift card plus other captured funds.
    const collectionBefore = await readCollection();
    const manualPaymentId = newId(ID_PREFIX.payment);
    await db.batch([
      db.insert(payment).values({
        id: manualPaymentId,
        storeId,
        paymentCollectionId: collectionBefore.id,
        amount: 3_500,
        currencyCode: "usd",
        providerId: "manual",
        capturedAt: new Date(),
      }),
      db.insert(capture).values({
        id: newId(ID_PREFIX.capture),
        storeId,
        paymentId: manualPaymentId,
        amount: 3_500,
      }),
      db.update(paymentCollection).set({
        authorizedAmount: sql`${paymentCollection.authorizedAmount} + 3500`,
        capturedAmount: sql`${paymentCollection.capturedAmount} + 3500`,
      }).where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.id, collectionBefore.id)
        )
      ),
    ]);

    const results = await Promise.allSettled([
      refundGiftCardPayment(db, storeId, paymentId, 500),
      removeGiftCardFromCart(db, storeId, cartId, cardId),
    ]);

    expect(results[0].status).toBe("rejected");
    if (results[0].status === "rejected") {
      expect(results[0].reason).toMatchObject({
        type: "conflict",
        code: "gift_card_refund_requires_order",
      });
    }
    expect(results[1].status).toBe("fulfilled");

    // Only the removal may credit the card.
    expect((await readCard(cardId)).balance).toBe(2_000);
    const collection = await readCollection();
    expect(collection.authorizedAmount).toBe(3_500);
    expect(collection.capturedAmount).toBe(3_500);
    expect(collection.refundedAmount).toBe(0);
    expect(await readRefunds(paymentId)).toHaveLength(0);
    const [paymentRow] = await db
      .select()
      .from(payment)
      .where(
        and(eq(payment.storeId, storeId), eq(payment.id, paymentId))
      );
    expect(paymentRow.canceledAt).not.toBeNull();
    const ledger = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.giftCardId, cardId),
          eq(giftCardTransaction.type, "refund")
        )
      );
    expect(ledger).toHaveLength(1);
    expect(ledger[0].balanceAfter).toBe(2_000);
    expect(
      (await getCartForStore(db, storeId, cartId)).giftCardTotal
    ).toBe(0);
  });

  test("rejects cart-level refunds until the order is completed", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;

    // No linked order yet.
    await expect(
      refundGiftCardPayment(db, storeId, paymentId, 500)
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_refund_requires_order",
      message: "Gift card refunds require a completed order",
    });
    await expect(
      refundPaymentForStore(db, storeId, paymentId, {
        amount: 500,
        idempotencyKey: "open-cart-refund",
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_refund_requires_order",
    });

    // Collection linked to an order, but the cart is not completed yet.
    const orderId = newId(ID_PREFIX.order);
    await db.batch([
      db.insert(order).values({
        id: orderId,
        storeId,
        cartId,
        displayId: 31,
        currencyCode: "usd",
      }),
      db
        .update(paymentCollection)
        .set({ orderId })
        .where(
          and(
            eq(paymentCollection.storeId, storeId),
            eq(paymentCollection.cartId, cartId)
          )
        ),
    ]);
    await expect(
      refundGiftCardPayment(db, storeId, paymentId, 500)
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_refund_requires_order",
    });

    // Completed cart without an order link also fails.
    await db.batch([
      db
        .update(paymentCollection)
        .set({ orderId: null })
        .where(
          and(
            eq(paymentCollection.storeId, storeId),
            eq(paymentCollection.cartId, cartId)
          )
        ),
      db
        .update(cartTable)
        .set({ completedAt: new Date() })
        .where(
          and(eq(cartTable.storeId, storeId), eq(cartTable.id, cartId))
        ),
    ]);
    await expect(
      refundGiftCardPayment(db, storeId, paymentId, 500)
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_refund_requires_order",
    });

    expect((await readCard(cardId)).balance).toBe(500);
    expect(await readRefunds(paymentId)).toHaveLength(0);
    expect((await readCollection()).refundedAmount).toBe(0);
    expect(
      (await getCartForStore(db, storeId, cartId)).giftCardTotal
    ).toBe(1_500);

    // Linking the completed cart to the order makes the refund possible.
    await db
      .update(paymentCollection)
      .set({ orderId })
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.cartId, cartId)
        )
      );
    await refundGiftCardPayment(db, storeId, paymentId, 500);
    expect((await readCard(cardId)).balance).toBe(1_000);
  });

  test("refunds a gift-card tender on a completed checkout order", async () => {
    await db
      .update(cartLineItem)
      .set({ requiresShipping: false })
      .where(
        and(eq(cartLineItem.storeId, storeId), eq(cartLineItem.cartId, cartId))
      );
    await db
      .update(cartTable)
      .set({ email: "buyer@example.com" })
      .where(and(eq(cartTable.storeId, storeId), eq(cartTable.id, cartId)));
    const big = await seedGiftCard(db, storeId, 6_000);
    const cart = await applyGiftCardToCart(db, storeId, cartId, {
      code: big.code,
    });
    const paymentId = cart.giftCards[0].paymentId;
    expect((await readCard(big.id)).balance).toBe(1_000);

    const completedOrder = await completeCartForStore(db, storeId, cartId, {
      requestPath: `/store/carts/${cartId}/complete`,
      requestMethod: "POST",
    });
    expect(completedOrder.paymentStatus).toBe("captured");
    expect(completedOrder.giftCardTotal).toBe(5_000);

    await refundGiftCardPayment(db, storeId, paymentId, 2_000);
    expect((await readCard(big.id)).balance).toBe(3_000);
    let [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, completedOrder.id));
    expect(orderRow.paymentStatus).toBe("partially_refunded");

    await refundGiftCardPayment(db, storeId, paymentId, 3_000);
    expect((await readCard(big.id)).balance).toBe(6_000);
    [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, completedOrder.id));
    expect(orderRow.paymentStatus).toBe("refunded");
  });

  test("returns to captured after a partially refunded gift-card order is re-collected", async () => {
    await db
      .update(cartLineItem)
      .set({ requiresShipping: false })
      .where(
        and(eq(cartLineItem.storeId, storeId), eq(cartLineItem.cartId, cartId))
      );
    await db
      .update(cartTable)
      .set({ email: "buyer@example.com" })
      .where(and(eq(cartTable.storeId, storeId), eq(cartTable.id, cartId)));
    const big = await seedGiftCard(db, storeId, 6_000);
    const cart = await applyGiftCardToCart(db, storeId, cartId, {
      code: big.code,
    });
    const paymentId = cart.giftCards[0].paymentId;

    const completedOrder = await completeCartForStore(db, storeId, cartId, {
      requestPath: `/store/carts/${cartId}/complete`,
      requestMethod: "POST",
    });
    expect(completedOrder.paymentStatus).toBe("captured");

    await refundGiftCardPayment(db, storeId, paymentId, 2_000);
    let [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, completedOrder.id));
    expect(orderRow.paymentStatus).toBe("partially_refunded");

    await recordManualPaymentForStore(db, storeId, completedOrder.id, {
      amount: 2_000,
    });
    [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, completedOrder.id));
    expect(orderRow.paymentStatus).toBe("captured");

    const collection = await readCollection();
    expect(collection.capturedAmount).toBe(7_000);
    expect(collection.refundedAmount).toBe(2_000);
  });
});
