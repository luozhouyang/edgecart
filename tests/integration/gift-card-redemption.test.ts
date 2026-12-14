import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  addCartShippingMethod,
  addLineItemToCart,
  addOrderEditActionForStore,
  applyGiftCardToCart,
  authorizePaymentSessionForStore,
  capturePaymentForStore,
  completeCartForStore,
  confirmOrderEditForStore,
  createApiKeyForStore,
  createCartForStore,
  createOrderEditForStore,
  createPaymentCollectionForStore,
  createPaymentSessionForStore,
  currency,
  generateGiftCardCode,
  getCartForStore,
  giftCard,
  giftCardTransaction,
  hashGiftCardCode,
  ID_PREFIX,
  newId,
  normalizeGiftCardCode,
  order,
  payment,
  paymentCollection,
  paymentSession,
  removeGiftCardFromCart,
  store,
  updateCartForStore,
  updateCartLineItem,
} from "../../packages/commerce/src/index.ts";
import { createApiKeySchema } from "../../packages/api-schemas/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const RAW_TOTAL = 5_000;

let db: any;
let storeId = "";
let regionId = "";
let variantId = "";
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

async function readCollectionFor(targetCartId: string) {
  const [row] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        eq(paymentCollection.cartId, targetCartId)
      )
    );
  return row;
}

async function readCollection() {
  return await readCollectionFor(cartId);
}

async function giftCardPaymentsFor(targetCartId: string) {
  const collection = await readCollectionFor(targetCartId);
  if (!collection) {
    return [];
  }
  return await db
    .select()
    .from(payment)
    .where(
      and(
        eq(payment.storeId, storeId),
        eq(payment.paymentCollectionId, collection.id),
        eq(payment.providerId, "gift_card")
      )
    );
}

/** A checkout-ready cart: address, shipping method and N regional-price lines. */
async function checkoutCart(quantity = 1): Promise<string> {
  const cart = await createCartForStore(db, storeId, [], {
    regionId,
    currencyCode: "usd",
    email: "buyer@example.com",
  } as never);
  await updateCartForStore(db, storeId, cart.id, {
    shippingAddress: {
      address1: "1 Test Street",
      city: "Testville",
      countryCode: "US",
    },
  } as never);
  await addLineItemToCart(db, storeId, cart.id, {
    variantId,
    quantity,
  } as never);
  await addCartShippingMethod(db, storeId, cart.id, {
    name: "Standard",
    amount: 0,
    isTaxInclusive: false,
  });
  return cart.id;
}

async function publishableKey(
  email = "storefront@example.com"
): Promise<string> {
  await signUpAndSignIn(email);
  await addStoreMember(storeId, email, "viewer");
  const user = await env.DB.prepare("select id from user where email = ?")
    .bind(email)
    .first<{ id: string }>();
  const created = await createApiKeyForStore(
    db,
    storeId,
    user!.id,
    createApiKeySchema.parse({ title: "Storefront", type: "publishable" })
  );
  return created.token;
}

async function storefrontRequest(
  path: string,
  key: string | null,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (key) {
    headers.set("x-publishable-api-key", key);
  }
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return await app.request(`http://localhost/api${path}`, {
    ...init,
    headers,
  });
}

function rejectedReason(result: PromiseSettledResult<unknown>): unknown {
  if (result.status !== "rejected") {
    throw new Error("expected the operation to be rejected");
  }
  return result.reason;
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  regionId = seeded.regionId;
  variantId = seeded.variantId;

  const cart = await createCartForStore(db, storeId, [], {
    currencyCode: "usd",
  } as never);
  cartId = cart.id;
  await addLineItemToCart(db, storeId, cartId, {
    variantId,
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
    expect(collection.status).toBe("partially_captured");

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

  test("caps the applied amount at the remaining cart total and stays reopenable", async () => {
    const big = await seedGiftCard(db, storeId, 10_000);
    const cart = await applyGiftCardToCart(db, storeId, cartId, {
      code: big.code,
      amount: 999_999,
    });

    expect(cart.giftCardTotal).toBe(RAW_TOTAL);
    expect(RAW_TOTAL - cart.giftCardTotal).toBe(0);
    expect((await readCard(big.id)).balance).toBe(RAW_TOTAL);

    const collection = await readCollection();
    expect(collection.status).toBe("partially_captured");
    expect(collection.completedAt).toBeNull();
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

  test("rejects applying onto an authorized or captured provider collection", async () => {
    const collection = await createPaymentCollectionForStore(db, storeId, {
      cartId,
    });
    const withSession = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      { providerId: "manual" }
    );
    const sessionId = withSession.sessions[withSession.sessions.length - 1]!.id;
    const authorized = await authorizePaymentSessionForStore(
      db,
      storeId,
      sessionId
    );
    expect(authorized.status).toBe("authorized");

    await expect(
      applyGiftCardToCart(db, storeId, cartId, { code })
    ).rejects.toMatchObject({ type: "conflict" });

    const providerPaymentId =
      authorized.payments[authorized.payments.length - 1]!.id;
    await capturePaymentForStore(db, storeId, providerPaymentId, {});

    await expect(
      applyGiftCardToCart(db, storeId, cartId, { code })
    ).rejects.toMatchObject({ type: "conflict" });

    expect((await readCard(cardId)).balance).toBe(2_000);
    expect(await giftCardPaymentsFor(cartId)).toHaveLength(0);
  });

  test("rejects removing while a provider session is pending", async () => {
    await applyGiftCardToCart(db, storeId, cartId, { code, amount: 1_500 });
    const collection = await readCollection();
    const withSession = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      { providerId: "manual" }
    );
    expect(withSession.sessions[withSession.sessions.length - 1]!.amount).toBe(
      3_500
    );

    await expect(
      removeGiftCardFromCart(db, storeId, cartId, cardId)
    ).rejects.toMatchObject({
      type: "conflict",
      code: "active_payment_session",
    });
    expect((await readCard(cardId)).balance).toBe(500);
    expect((await getCartForStore(db, storeId, cartId)).giftCardTotal).toBe(
      1_500
    );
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

  test("scopes idempotency keys to the cart, card and requested amount", async () => {
    await applyGiftCardToCart(db, storeId, cartId, {
      code,
      amount: 1_000,
      idempotencyKey: "gift-card-redeem-scope",
    });

    await expect(
      applyGiftCardToCart(db, storeId, cartId, {
        code,
        amount: 500,
        idempotencyKey: "gift-card-redeem-scope",
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const otherCart = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
    } as never);
    await addLineItemToCart(db, storeId, otherCart.id, {
      variantId,
      quantity: 1,
    } as never);
    await expect(
      applyGiftCardToCart(db, storeId, otherCart.id, {
        code,
        amount: 1_000,
        idempotencyKey: "gift-card-redeem-scope",
      })
    ).rejects.toMatchObject({ type: "conflict" });

    await expect(
      applyGiftCardToCart(db, storeId, cartId, {
        code,
        idempotencyKey: "gift-card-remove:pay_reserved",
      })
    ).rejects.toMatchObject({ type: "invalid_data" });

    expect((await readCard(cardId)).balance).toBe(1_000);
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

  test("concurrent applies never commit money without the balance movement", async () => {
    const attempts = await Promise.allSettled([
      applyGiftCardToCart(db, storeId, cartId, { code, amount: 1_000 }),
      applyGiftCardToCart(db, storeId, cartId, { code, amount: 1_000 }),
    ]);
    expect(
      attempts.some((attempt) => attempt.status === "fulfilled")
    ).toBe(true);
    const rejected = attempts.filter(
      (attempt) => attempt.status === "rejected"
    );
    for (const attempt of rejected) {
      expect(rejectedReason(attempt)).toMatchObject({ type: "conflict" });
      // A rejecting caller retries; the retry must succeed rather than
      // silently dropping the tender.
      await applyGiftCardToCart(db, storeId, cartId, { code, amount: 1_000 });
    }

    const cart = await getCartForStore(db, storeId, cartId);
    const card = await readCard(cardId);
    expect(cart.giftCardTotal).toBe(2_000);
    expect(card.balance).toBe(2_000 - cart.giftCardTotal);
    expect(cart.giftCards).toHaveLength(2);

    const collection = await readCollection();
    expect(collection.authorizedAmount).toBe(2_000);
    expect(collection.capturedAmount).toBe(2_000);

    const redeemRows = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.type, "redeem")
        )
      );
    expect(redeemRows).toHaveLength(2);
    expect(await giftCardPaymentsFor(cartId)).toHaveLength(2);
  });

  test("concurrent full-balance applies charge the card exactly once", async () => {
    const attempts = await Promise.allSettled([
      applyGiftCardToCart(db, storeId, cartId, { code, amount: 2_000 }),
      applyGiftCardToCart(db, storeId, cartId, { code, amount: 2_000 }),
    ]);
    const fulfilled = attempts.filter(
      (attempt) => attempt.status === "fulfilled"
    );
    const rejected = attempts.filter(
      (attempt) => attempt.status === "rejected"
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const reason = rejectedReason(rejected[0]!) as { type?: string };
    // Raced: the CAS sentinel reports a conflict. Serialized: the second
    // attempt observes a spent card and rejects as invalid data.
    expect(["conflict", "invalid_data"]).toContain(reason.type);

    const cart = await getCartForStore(db, storeId, cartId);
    expect(cart.giftCardTotal).toBe(2_000);
    expect(cart.giftCards).toHaveLength(1);
    expect((await readCard(cardId)).balance).toBe(0);
    expect(await giftCardPaymentsFor(cartId)).toHaveLength(1);

    const collection = await readCollection();
    expect(collection.authorizedAmount).toBe(2_000);
    expect(collection.capturedAmount).toBe(2_000);
  });

  test("concurrent removals from two carts credit the card exactly once each", async () => {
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

    const results = await Promise.allSettled([
      removeGiftCardFromCart(db, storeId, cartId, cardId),
      removeGiftCardFromCart(db, storeId, otherCart.id, cardId),
    ]);
    for (const result of results) {
      if (result.status === "rejected") {
        expect(rejectedReason(result)).toMatchObject({ type: "conflict" });
      }
    }

    // Retry any lost race exactly as a caller would.
    for (let index = 0; index < results.length; index += 1) {
      if (results[index].status === "rejected") {
        const targetCartId = index === 0 ? cartId : otherCart.id;
        await removeGiftCardFromCart(db, storeId, targetCartId, cardId);
      }
    }

    expect((await readCard(cardId)).balance).toBe(2_000);
    expect((await getCartForStore(db, storeId, cartId)).giftCardTotal).toBe(0);
    expect(
      (await getCartForStore(db, storeId, otherCart.id)).giftCardTotal
    ).toBe(0);
  });

  test("a fully gift-card-covered cart can grow and open a remaining session", async () => {
    const big = await seedGiftCard(db, storeId, 10_000);
    await applyGiftCardToCart(db, storeId, cartId, {
      code: big.code,
      amount: 999_999,
    });
    const grown = await addLineItemToCart(db, storeId, cartId, {
      variantId,
      quantity: 1,
    } as never);
    expect(grown.total).toBe(10_000);
    expect(grown.giftCardTotal).toBe(RAW_TOTAL);

    const refreshed = await createPaymentCollectionForStore(db, storeId, {
      cartId,
    });
    expect(refreshed.amount).toBe(10_000);
    expect(refreshed.status).toBe("partially_captured");

    const withSession = await createPaymentSessionForStore(
      db,
      storeId,
      refreshed.id,
      { providerId: "manual" }
    );
    const session = withSession.sessions[withSession.sessions.length - 1]!;
    expect(session.amount).toBe(5_000);
  });

  test("a second card applies after the cart grows past full coverage", async () => {
    const big = await seedGiftCard(db, storeId, 10_000);
    await applyGiftCardToCart(db, storeId, cartId, {
      code: big.code,
      amount: 999_999,
    });
    await addLineItemToCart(db, storeId, cartId, {
      variantId,
      quantity: 1,
    } as never);

    const second = await seedGiftCard(db, storeId, 1_000);
    const cart = await applyGiftCardToCart(db, storeId, cartId, {
      code: second.code,
      amount: 1_000,
    });
    expect(cart.total).toBe(10_000);
    expect(cart.giftCardTotal).toBe(6_000);
    expect((await readCard(second.id)).balance).toBe(0);
    expect((await readCollection()).status).toBe("partially_captured");
  });

  test("checkout fails closed when a removal leaves gift cards above the total", async () => {
    const target = await checkoutCart(2);
    const card = await seedGiftCard(db, storeId, 8_000);
    await applyGiftCardToCart(db, storeId, target, {
      code: card.code,
      amount: 6_000,
    });

    const before = await getCartForStore(db, storeId, target);
    await updateCartLineItem(
      db,
      storeId,
      target,
      before.items[0].id,
      { quantity: 1 } as never
    );
    const after = await getCartForStore(db, storeId, target);
    expect(after.total).toBe(4_000);
    expect(after.giftCardTotal).toBe(6_000);

    await expect(
      completeCartForStore(db, storeId, target, {
        requestPath: `/store/carts/${target}/complete`,
        requestMethod: "POST",
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_total_exceeded",
    });
  });

  test("checkout fails closed when an overlay drops the total below gift cards", async () => {
    const target = await checkoutCart(1);
    const card = await seedGiftCard(db, storeId, 2_000);
    await applyGiftCardToCart(db, storeId, target, {
      code: card.code,
      amount: 2_000,
    });

    await expect(
      completeCartForStore(db, storeId, target, {
        requestPath: `/store/carts/${target}/complete`,
        requestMethod: "POST",
        prepareCart: async (cart) => ({
          ...cart,
          total: 1_000,
          itemTotal: 1_000,
        }),
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_total_exceeded",
    });
  });

  test("an order edit carries the order gift-card total into the new version", async () => {
    const target = await checkoutCart(1);
    const card = await seedGiftCard(db, storeId, 3_000);
    await applyGiftCardToCart(db, storeId, target, {
      code: card.code,
      amount: 3_000,
    });
    const collection = await readCollectionFor(target);
    const withSession = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      { providerId: "manual" }
    );
    await authorizePaymentSessionForStore(
      db,
      storeId,
      withSession.sessions[withSession.sessions.length - 1]!.id
    );

    const order = await completeCartForStore(db, storeId, target, {
      requestPath: `/store/carts/${target}/complete`,
      requestMethod: "POST",
    });
    expect(order.total).toBe(4_000);
    expect(order.giftCardTotal).toBe(3_000);

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    } as never);
    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );

    expect(after.total).toBe(8_000);
    expect(after.giftCardTotal).toBe(3_000);
    expect(after.summary?.totals.giftCardTotal).toBe(3_000);
  });

  test("storefront HTTP routes require auth and redeem/remove with per-store codes", async () => {
    const missingKey = await storefrontRequest(
      "/store/gift-cards/redeem",
      null,
      {
        method: "POST",
        body: JSON.stringify({ cartId, code, amount: 1_000 }),
      }
    );
    expect(missingKey.status).toBe(401);

    const key = await publishableKey();
    const redeemed = await storefrontRequest(
      "/store/gift-cards/redeem",
      key,
      {
        method: "POST",
        body: JSON.stringify({ cartId, code, amount: 1_000 }),
      }
    );
    expect(redeemed.status).toBe(200);
    const redeemedBody = (await redeemed.json()) as {
      cart: {
        giftCardTotal: number;
        giftCards: { giftCardId: string; amount: number }[];
      };
    };
    expect(redeemedBody.cart.giftCardTotal).toBe(1_000);
    expect(redeemedBody.cart.giftCards[0]).toMatchObject({
      giftCardId: cardId,
      amount: 1_000,
    });

    await db.insert(store).values({
      id: "str_other",
      name: "Other store",
      handle: "other-store",
    });
    const other = await seedGiftCard(db, "str_other", 1_000);
    const crossStore = await storefrontRequest(
      "/store/gift-cards/redeem",
      key,
      {
        method: "POST",
        body: JSON.stringify({ cartId, code: other.code }),
      }
    );
    expect(crossStore.status).toBe(404);

    const removed = await storefrontRequest(
      `/store/carts/${cartId}/gift-cards/${cardId}`,
      key,
      { method: "DELETE" }
    );
    expect(removed.status).toBe(200);
    const removedBody = (await removed.json()) as {
      cart: { giftCardTotal: number; giftCards: unknown[] };
    };
    expect(removedBody.cart.giftCardTotal).toBe(0);
    expect(removedBody.cart.giftCards).toEqual([]);
    expect((await readCard(cardId)).balance).toBe(2_000);
  });

  test("blocks a cart after ten failed redemption attempts", async () => {
    const key = await publishableKey("gift-card-limiter@example.com");
    const fresh = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
    } as never);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const failed = await storefrontRequest(
        "/store/gift-cards/redeem",
        key,
        {
          method: "POST",
          body: JSON.stringify({
            cartId: fresh.id,
            code: "0000-0000-0000-0000",
          }),
        }
      );
      expect(failed.status).toBe(404);
    }

    const blocked = await storefrontRequest(
      "/store/gift-cards/redeem",
      key,
      {
        method: "POST",
        body: JSON.stringify({
          cartId: fresh.id,
          code: "0000-0000-0000-0000",
        }),
      }
    );
    expect(blocked.status).toBe(429);
    const blockedBody = (await blocked.json()) as { code?: string };
    expect(blockedBody.code).toBe("rate_limit_exceeded");
  });

  test("order gift cards require the guest token and reveal fails cleanly without a key", async () => {
    const key = await publishableKey("order-gift-cards@example.com");
    const orderId = "ord_gift_card_http";
    await db.insert(order).values({
      id: orderId,
      storeId,
      cartId,
      displayId: 9_001,
      currencyCode: "usd",
      status: "completed",
      paymentStatus: "captured",
      guestToken: "guest-token-123",
    });
    await db
      .update(giftCard)
      .set({ orderId })
      .where(eq(giftCard.id, cardId));

    const anonymous = await storefrontRequest(
      `/store/orders/${orderId}/gift-cards`,
      key
    );
    expect(anonymous.status).toBe(404);

    const wrongToken = await storefrontRequest(
      `/store/orders/${orderId}/gift-cards`,
      key,
      { headers: { "x-guest-token": "wrong-token" } }
    );
    expect(wrongToken.status).toBe(404);

    const listed = await storefrontRequest(
      `/store/orders/${orderId}/gift-cards`,
      key,
      { headers: { "x-guest-token": "guest-token-123" } }
    );
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as {
      giftCards: { id: string; codeLast4: string; revealAvailable: boolean }[];
    };
    expect(listedBody.giftCards).toHaveLength(1);
    expect(listedBody.giftCards[0]).toMatchObject({
      id: cardId,
      codeLast4: normalizeGiftCardCode(code).slice(-4),
      revealAvailable: false,
    });

    const reveal = await storefrontRequest(
      `/store/orders/${orderId}/gift-cards/${cardId}/reveal`,
      key,
      {
        method: "POST",
        headers: { "x-guest-token": "guest-token-123" },
      }
    );
    expect(reveal.status).toBe(400);
    const revealBody = (await reveal.json()) as { code?: string };
    expect(revealBody.code).toBe("gift_card_reveal_unavailable");
  });
});
