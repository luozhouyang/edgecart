import { beforeEach, describe, expect, test } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  addLineItemToCart,
  applyGiftCardToCart,
  createCartForStore,
  generateGiftCardCode,
  giftCard,
  giftCardTransaction,
  hashGiftCardCode,
  ID_PREFIX,
  newId,
  normalizeGiftCardCode,
  order,
  orderReturn,
  outboxEvent,
  paymentCollection,
  refund,
  refundGiftCardPayment,
  refundPaymentForStore,
  removeGiftCardFromCart,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

const CARD_AMOUNT = 2_000;

let db: any;
let storeId = "";
let cartId = "";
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

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;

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

  test("does not refund a payment from another store", async () => {
    const cart = await applyGiftCard(1_500);
    const paymentId = cart.giftCards[0].paymentId;

    await expect(
      refundGiftCardPayment(db, "str_other", paymentId, 500)
    ).rejects.toMatchObject({ type: "not_found" });
    await expect(
      refundPaymentForStore(db, "str_other", paymentId, {
        amount: 500,
        idempotencyKey: "gift-refund-other-store",
      })
    ).rejects.toMatchObject({ type: "not_found" });

    expect((await readCard(cardId)).balance).toBe(500);
    expect(await readRefunds(paymentId)).toHaveLength(0);
    expect((await readCollection()).refundedAmount).toBe(0);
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
});
