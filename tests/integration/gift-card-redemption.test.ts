import { beforeEach, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  addLineItemToCart,
  applyGiftCardToCart,
  createCartForStore,
  createPaymentCollectionForStore,
  currency,
  generateGiftCardCode,
  getCartForStore,
  giftCard,
  giftCardTransaction,
  hashGiftCardCode,
  ID_PREFIX,
  newId,
  normalizeGiftCardCode,
  payment,
  paymentCollection,
  paymentSession,
  removeGiftCardFromCart,
  store,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

const RAW_TOTAL = 5_000;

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

  const card = await seedGiftCard(db, storeId, 2_000);
  cardId = card.id;
  code = card.code;
});

describe("gift card redemption", () => {
  test("applies a gift card and reports giftCardTotal without changing total", async () => {
    const cart = await applyGiftCardToCart(db, storeId, cartId, {
      code,
      amount: 1_500,
    });

    expect(cart.total).toBe(RAW_TOTAL);
    expect(cart.giftCardTotal).toBe(1_500);
    expect(cart.giftCards).toHaveLength(1);
    expect(cart.giftCards[0]).toMatchObject({
      giftCardId: cardId,
      last4: normalizeGiftCardCode(code).slice(-4),
      amount: 1_500,
    });
    expect(cart.giftCards[0].paymentId).toMatch(/^pay/);

    expect((await readCard(cardId)).balance).toBe(500);

    const collection = await readCollection();
    expect(collection.authorizedAmount).toBe(1_500);
    expect(collection.capturedAmount).toBe(1_500);

    // A fresh read assembles the same tender list.
    const read = await getCartForStore(db, storeId, cartId);
    expect(read.giftCardTotal).toBe(1_500);
    expect(RAW_TOTAL - read.giftCardTotal).toBe(3_500);
  });

  test("caps the applied amount at the card balance", async () => {
    const cart = await applyGiftCardToCart(db, storeId, cartId, {
      code,
      amount: 999_999,
    });

    expect(cart.giftCardTotal).toBe(2_000);
    expect((await readCard(cardId)).balance).toBe(0);
    await expect(
      applyGiftCardToCart(db, storeId, cartId, { code })
    ).rejects.toMatchObject({ type: "invalid_data" });
  });

  test("caps the applied amount at the remaining cart total", async () => {
    const big = await seedGiftCard(db, storeId, 10_000);
    const cart = await applyGiftCardToCart(db, storeId, cartId, {
      code: big.code,
      amount: 999_999,
    });

    expect(cart.giftCardTotal).toBe(RAW_TOTAL);
    expect(RAW_TOTAL - cart.giftCardTotal).toBe(0);
    expect((await readCard(big.id)).balance).toBe(RAW_TOTAL);
    expect((await readCollection()).status).toBe("completed");
  });

  test("removing a gift card restores the balance and is idempotent", async () => {
    await applyGiftCardToCart(db, storeId, cartId, { code, amount: 1_500 });
    const cart = await removeGiftCardFromCart(db, storeId, cartId, cardId);

    expect(cart.giftCardTotal).toBe(0);
    expect(cart.giftCards).toEqual([]);
    expect((await readCard(cardId)).balance).toBe(2_000);

    const collection = await readCollection();
    expect(collection.authorizedAmount).toBe(0);
    expect(collection.capturedAmount).toBe(0);
    expect(collection.status).toBe("not_paid");

    const [cancelled] = await db
      .select()
      .from(payment)
      .where(
        and(
          eq(payment.storeId, storeId),
          eq(payment.providerId, "gift_card")
        )
      );
    expect(cancelled.canceledAt).not.toBeNull();

    const replay = await removeGiftCardFromCart(db, storeId, cartId, cardId);
    expect(replay.giftCardTotal).toBe(0);
    expect((await readCard(cardId)).balance).toBe(2_000);
  });

  test("rejects a card in another currency", async () => {
    await db.insert(currency).values({
      code: "eur",
      symbol: "EUR",
      symbolNative: "EUR",
      name: "Euro",
      decimalDigits: 2,
    });
    const eur = await seedGiftCard(db, storeId, 1_000, "eur");

    await expect(
      applyGiftCardToCart(db, storeId, cartId, { code: eur.code })
    ).rejects.toMatchObject({ type: "invalid_data" });
  });

  test("hides draft-order and order-edit carts", async () => {
    for (const metadata of [{ draftOrder: true }, { orderEdit: true }]) {
      const hidden = await createCartForStore(db, storeId, [], {
        currencyCode: "usd",
        metadata,
      } as never);

      await expect(
        applyGiftCardToCart(db, storeId, hidden.id, { code })
      ).rejects.toMatchObject({ type: "not_found" });
      await expect(
        removeGiftCardFromCart(db, storeId, hidden.id, cardId)
      ).rejects.toMatchObject({ type: "not_found" });
    }
  });

  test("rejects applying while a provider session is active", async () => {
    const collection = await createPaymentCollectionForStore(db, storeId, {
      cartId,
    });
    await db.insert(paymentSession).values({
      id: "payses_gift_card_test",
      storeId,
      paymentCollectionId: collection.id,
      currencyCode: "usd",
      amount: RAW_TOTAL,
      providerId: "manual",
      status: "pending",
    });

    await expect(
      applyGiftCardToCart(db, storeId, cartId, { code })
    ).rejects.toMatchObject({ type: "conflict" });
    expect((await readCard(cardId)).balance).toBe(2_000);
  });

  test("replays an idempotency key without spending twice", async () => {
    const input = {
      code,
      amount: 1_500,
      idempotencyKey: "gift-card-redeem-replay",
    };
    const first = await applyGiftCardToCart(db, storeId, cartId, input);
    const second = await applyGiftCardToCart(db, storeId, cartId, input);

    expect(first.giftCardTotal).toBe(1_500);
    expect(second.giftCardTotal).toBe(1_500);
    expect((await readCard(cardId)).balance).toBe(500);

    const txs = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.type, "redeem")
        )
      );
    expect(txs).toHaveLength(1);
  });

  test("does not find a code issued by another store", async () => {
    await db.insert(store).values({
      id: "str_other",
      name: "Other store",
      handle: "other-store",
    });
    const other = await seedGiftCard(db, "str_other", 1_000);

    await expect(
      applyGiftCardToCart(db, storeId, cartId, { code: other.code })
    ).rejects.toMatchObject({ type: "not_found" });
  });

  test("rejects removing a card that is not applied", async () => {
    await expect(
      removeGiftCardFromCart(db, storeId, cartId, cardId)
    ).rejects.toMatchObject({ type: "not_found" });
  });
});
