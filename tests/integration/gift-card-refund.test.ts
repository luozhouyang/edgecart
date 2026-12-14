import { beforeEach, describe, expect, test } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  addLineItemToCart,
  applyGiftCardToCart,
  capture,
  createCartForStore,
  createPaymentCollectionForStore,
  generateGiftCardCode,
  getCartForStore,
  giftCard,
  giftCardTransaction,
  hashGiftCardCode,
  ID_PREFIX,
  newId,
  normalizeGiftCardCode,
  order,
  orderReturn,
  outboxEvent,
  payment,
  paymentCollection,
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
    await db.insert(order).values({
      id: "ord_gift_refund",
      storeId,
      cartId,
      displayId: 21,
      currencyCode: "usd",
    });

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
      .where(eq(order.id, "ord_gift_refund"));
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
      order_id: "ord_gift_refund",
    });
  });

  test("allows partial refunds and rejects over-refunds", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;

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

    await db
      .update(giftCard)
      .set({ status: "disabled" })
      .where(
        and(eq(giftCard.storeId, storeId), eq(giftCard.id, cardId))
      );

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
    await db
      .update(giftCard)
      .set({ status: "active" })
      .where(
        and(eq(giftCard.storeId, storeId), eq(giftCard.id, cardId))
      );
    await refundGiftCardPayment(db, storeId, paymentId, 500);
    expect((await readCard(cardId)).balance).toBe(1_000);
  });

  test("replays an idempotent refund without crediting twice", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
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

    const otherStoreId = "str_other_gift_refund";
    await db.insert(store).values({
      id: otherStoreId,
      name: "Other store",
      handle: "other-store-gift-refund",
    });
    const otherCard = await seedGiftCard(db, otherStoreId, 1_500);
    const otherCollectionId = newId(ID_PREFIX.paymentCollection);
    const otherPaymentId = newId(ID_PREFIX.payment);
    await db.batch([
      db.insert(paymentCollection).values({
        id: otherCollectionId,
        storeId: otherStoreId,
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

  test("credits an expired card so the refund is not trapped", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;
    await db
      .update(giftCard)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(
        and(eq(giftCard.storeId, storeId), eq(giftCard.id, cardId))
      );

    await refundGiftCardPayment(db, storeId, paymentId, 500);

    expect((await readCard(cardId)).balance).toBe(1_000);
    expect(await readRefunds(paymentId)).toHaveLength(1);
  });

  test("rejects removing a tender that already has a succeeded refund", async () => {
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

    await refundPaymentForStore(db, storeId, paymentId, {
      amount: 500,
      idempotencyKey: "refund-before-removal",
    });
    expect((await readCard(cardId)).balance).toBe(1_000);

    await expect(
      removeGiftCardFromCart(db, storeId, cartId, cardId)
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_refunded",
    });

    expect((await readCard(cardId)).balance).toBe(1_000);
    const collection = await readCollection();
    expect(collection.refundedAmount).toBe(500);
    expect(collection.authorizedAmount).toBe(5_000);
    expect(collection.capturedAmount).toBe(5_000);
    const [paymentRow] = await db
      .select()
      .from(payment)
      .where(
        and(eq(payment.storeId, storeId), eq(payment.id, paymentId))
      );
    expect(paymentRow.canceledAt).toBeNull();
    expect((await getCartForStore(db, storeId, cartId)).giftCardTotal).toBe(
      1_500
    );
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
      db.insert(order).values({
        id: "ord_mixed_refund",
        storeId,
        cartId,
        displayId: 23,
        currencyCode: "usd",
      }),
    ]);

    const first = await refundPaymentForStore(db, storeId, paymentId, {
      amount: 500,
      idempotencyKey: "mixed-refund-1",
    });
    expect(first.refundedAmount).toBe(500);
    let [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, "ord_mixed_refund"));
    expect(orderRow.paymentStatus).toBe("partially_refunded");

    const second = await refundPaymentForStore(db, storeId, paymentId, {
      amount: 1_000,
      idempotencyKey: "mixed-refund-2",
    });
    expect(second.refundedAmount).toBe(1_500);
    [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.id, "ord_mixed_refund"));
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

    await db.batch([
      db.insert(order).values({
        id: "ord_gift_return",
        storeId,
        cartId,
        displayId: 22,
        currencyCode: "usd",
      }),
      db.insert(orderReturn).values({
        id: "ret_gift_refund",
        storeId,
        orderId: "ord_gift_return",
        status: "received",
      }),
    ]);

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
    await createPaymentCollectionForStore(db, storeId, { cartId });
    const gated = deferBatches(db, 2);

    const results = await Promise.allSettled([
      applyGiftCardToCart(gated, storeId, cartId, {
        code: second.code,
        amount: 500,
      }),
      applyGiftCardToCart(gated, storeId, cartId, {
        code: second.code,
        amount: 500,
      }),
    ]);
    expect(results.every((result) => result.status === "fulfilled")).toBe(
      true
    );

    expect((await readCard(second.id)).balance).toBe(0);
    const cart = await getCartForStore(db, storeId, cartId);
    expect(cart.giftCardTotal).toBe(1_000);
    expect(cart.giftCards).toHaveLength(2);

    const collection = await readCollection();
    expect(collection.authorizedAmount).toBe(1_000);
    expect(collection.capturedAmount).toBe(1_000);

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

  test("concurrent refund and removal on a mixed collection credit only once", async () => {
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

    const gated = deferBatches(db, 2);
    const results = await Promise.allSettled([
      refundGiftCardPayment(gated, storeId, paymentId, 500),
      removeGiftCardFromCart(gated, storeId, cartId, cardId),
    ]);

    const refundWon = results[0].status === "fulfilled";
    const removalWon = results[1].status === "fulfilled";
    expect(refundWon !== removalWon).toBe(true);
    const loser = results[refundWon ? 1 : 0];
    expect(loser.status).toBe("rejected");
    if (loser.status === "rejected") {
      expect(loser.reason).toMatchObject({ type: "conflict" });
    }

    const card = await readCard(cardId);
    const collection = await readCollection();
    const refunds = await readRefunds(paymentId);
    const [paymentRow] = await db
      .select()
      .from(payment)
      .where(
        and(eq(payment.storeId, storeId), eq(payment.id, paymentId))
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
    // Exactly one side may write the refund ledger and credit the card.
    expect(ledger).toHaveLength(1);

    if (refundWon) {
      expect(card.balance).toBe(1_000);
      expect(ledger[0].balanceAfter).toBe(1_000);
      expect(refunds).toHaveLength(1);
      expect(paymentRow.canceledAt).toBeNull();
      expect(collection.authorizedAmount).toBe(5_000);
      expect(collection.capturedAmount).toBe(5_000);
      expect(collection.refundedAmount).toBe(500);
      expect(
        (await getCartForStore(db, storeId, cartId)).giftCardTotal
      ).toBe(1_500);
    } else {
      expect(card.balance).toBe(2_000);
      expect(ledger[0].balanceAfter).toBe(2_000);
      expect(refunds).toHaveLength(0);
      expect(paymentRow.canceledAt).not.toBeNull();
      expect(collection.authorizedAmount).toBe(3_500);
      expect(collection.capturedAmount).toBe(3_500);
      expect(collection.refundedAmount).toBe(0);
      expect(
        (await getCartForStore(db, storeId, cartId)).giftCardTotal
      ).toBe(0);
    }
  });
});
