import { beforeEach, describe, expect, test, vi } from "vitest";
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
  createGiftCardForStore,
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
import {
  claimGiftCardAttempt,
  releaseGiftCardAttempt,
} from "../../apps/edgecart/src/server/middlewares/ratelimit.ts";
import { createApiKeySchema } from "../../packages/api-schemas/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

const RAW_TOTAL = 5_000;
// Must match the GIFT_CARD_ENCRYPTION_KEY binding in vitest.workers.config.mts.
const TEST_ENCRYPTION_KEY = "unit-test-gift-card-key";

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

/**
 * Pauses the first D1 batch reached through the returned proxy until release()
 * is called, so a caller can finish its pre-reads and then race a second
 * writer (for example checkout completion) before its batch commits.
 */
function pauseBatch(database: any) {
  let markArrived!: () => void;
  let release!: () => void;
  const arrived = new Promise<void>((resolve) => {
    markArrived = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const proxy = new Proxy(database, {
    get(target, property, receiver) {
      if (property === "batch") {
        return async (statements: any[]) => {
          markArrived();
          await gate;
          return await target.batch(statements);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { proxy, arrived, release };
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

    // A different card whose balance was spent elsewhere cannot be applied.
    const drained = await seedGiftCard(db, storeId, 500);
    const otherCart = await createCartForStore(db, storeId, [], {
      currencyCode: "usd",
    } as never);
    await addLineItemToCart(db, storeId, otherCart.id, {
      variantId,
      quantity: 1,
    } as never);
    await applyGiftCardToCart(db, storeId, otherCart.id, {
      code: drained.code,
      amount: 500,
    });
    expect((await readCard(drained.id)).balance).toBe(0);
    await expect(
      applyGiftCardToCart(db, storeId, cartId, { code: drained.code })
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
    const cards = [
      await seedGiftCard(db, storeId, 1_000),
      await seedGiftCard(db, storeId, 1_000),
    ];
    const attempts = await Promise.allSettled(
      cards.map((card) =>
        applyGiftCardToCart(db, storeId, cartId, {
          code: card.code,
          amount: 1_000,
        })
      )
    );
    expect(
      attempts.some((attempt) => attempt.status === "fulfilled")
    ).toBe(true);
    for (let index = 0; index < attempts.length; index += 1) {
      const attempt = attempts[index];
      if (attempt.status === "rejected") {
        expect(rejectedReason(attempt)).toMatchObject({ type: "conflict" });
        // A rejecting caller retries; the retry must succeed rather than
        // silently dropping the tender.
        await applyGiftCardToCart(db, storeId, cartId, {
          code: cards[index].code,
          amount: 1_000,
        });
      }
    }

    const cart = await getCartForStore(db, storeId, cartId);
    expect(cart.giftCardTotal).toBe(2_000);
    expect(cart.giftCards).toHaveLength(2);
    for (const card of cards) {
      expect((await readCard(card.id)).balance).toBe(0);
    }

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
    // Raced: the guard sentinel reports a conflict. Serialized: the second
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

  test("successful redemptions do not consume the failure budget and ten failures block the cart", async () => {
    const key = await publishableKey("gift-card-limiter@example.com");

    const success = await storefrontRequest(
      "/store/gift-cards/redeem",
      key,
      {
        method: "POST",
        body: JSON.stringify({ cartId, code, amount: 1_000 }),
      }
    );
    expect(success.status).toBe(200);
    const budget = await env.DB.prepare(
      "SELECT count FROM storefront_rate_limit WHERE store_id = ?"
    )
      .bind(storeId)
      .all<{ count: number }>();
    expect(budget.results.every((row) => Number(row.count) === 0)).toBe(
      true
    );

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

  test("parallel claims are bounded and cart rotation hits the per-IP bucket", async () => {
    const burst = await Promise.all(
      Array.from({ length: 12 }, () =>
        claimGiftCardAttempt(storeId, "cart_burst", "203.0.113.7")
      )
    );
    const allowed = burst.filter((claim) => claim.allowed);
    expect(allowed).toHaveLength(10);
    await Promise.all(allowed.map((claim) => releaseGiftCardAttempt(claim)));

    const rotatingIp = "198.51.100.9";
    for (let cart = 0; cart < 3; cart += 1) {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const claim = await claimGiftCardAttempt(
          storeId,
          `cart_rotate_${cart}`,
          rotatingIp
        );
        expect(claim.allowed).toBe(true);
      }
    }
    const rotated = await claimGiftCardAttempt(
      storeId,
      "cart_rotate_overflow",
      rotatingIp
    );
    expect(rotated.allowed).toBe(false);
    expect(rotated.blockedBy).toBe("ip");

    await db.insert(store).values({
      id: "str_other_limiter",
      name: "Other limiter store",
      handle: "other-limiter-store",
    });
    const otherStore = await claimGiftCardAttempt(
      "str_other_limiter",
      "cart_rotate_overflow",
      rotatingIp
    );
    expect(otherStore.allowed).toBe(true);
    await releaseGiftCardAttempt(otherStore);
  });

  test("cart ownership is checked before limiter budget is consumed", async () => {
    const key = await publishableKey("gift-card-limiter@example.com");
    await db.insert(store).values({
      id: "str_other_cart",
      name: "Other cart store",
      handle: "other-cart-store",
    });
    const otherCart = await createCartForStore(db, "str_other_cart", [], {
      currencyCode: "usd",
    } as never);

    const crossStore = await storefrontRequest(
      "/store/gift-cards/redeem",
      key,
      {
        method: "POST",
        body: JSON.stringify({ cartId: otherCart.id, code }),
      }
    );
    expect(crossStore.status).toBe(404);

    const rows = await env.DB.prepare(
      "SELECT count FROM storefront_rate_limit WHERE store_id = ?"
    )
      .bind(storeId)
      .all<{ count: number }>();
    expect(rows.results).toHaveLength(0);
  });

  test("a failed redemption never logs the submitted gift-card code", async () => {
    const key = await publishableKey("gift-card-limiter@example.com");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const failed = await storefrontRequest(
        "/store/gift-cards/redeem",
        key,
        {
          method: "POST",
          body: JSON.stringify({
            cartId,
            code: "AAAA-BBBB-CCCC-DDDD",
          }),
        }
      );
      expect(failed.status).toBe(404);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain("AAAA-BBBB-CCCC-DDDD");
      expect(logged).not.toContain("AAAABBBBCCCCDDDD");
    } finally {
      warn.mockRestore();
    }
  });

  test("clears active provider sessions so gift cards can be removed again", async () => {
    const key = await publishableKey("gift-card-limiter@example.com");
    await applyGiftCardToCart(db, storeId, cartId, {
      code,
      amount: 1_000,
    });
    const collection = await readCollection();
    const withSession = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      { providerId: "manual" }
    );
    const session = withSession.sessions[withSession.sessions.length - 1]!;

    await expect(
      removeGiftCardFromCart(db, storeId, cartId, cardId)
    ).rejects.toMatchObject({ code: "active_payment_session" });

    const cleared = await storefrontRequest(
      `/store/carts/${cartId}/gift-cards/clear-payment-sessions`,
      key,
      { method: "POST" }
    );
    expect(cleared.status).toBe(200);
    const clearedBody = (await cleared.json()) as {
      canceledSessions: number;
    };
    expect(clearedBody.canceledSessions).toBe(1);

    const [cancelled] = await db
      .select()
      .from(paymentSession)
      .where(eq(paymentSession.id, session.id));
    expect(cancelled.status).toBe("canceled");

    const removed = await storefrontRequest(
      `/store/carts/${cartId}/gift-cards/${cardId}`,
      key,
      { method: "DELETE" }
    );
    expect(removed.status).toBe(200);
  });

  test("order gift cards require a stored ciphertext when encryption is enabled", async () => {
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

  test("guest lists purchased cards without codes and reveals with the configured key", async () => {
    const key = await publishableKey("gift-card-limiter@example.com");
    const orderId = "ord_gift_card_reveal";
    const guestToken = "guest-reveal-token";
    await db.insert(order).values({
      id: orderId,
      storeId,
      cartId,
      displayId: 9_002,
      currencyCode: "usd",
      status: "completed",
      paymentStatus: "captured",
      guestToken,
    });
    const issued = await createGiftCardForStore(
      db,
      storeId,
      {
        amount: 2_500,
        currencyCode: "usd",
        orderId,
      },
      { encryptionKey: TEST_ENCRYPTION_KEY }
    );
    expect(issued.code).not.toBeNull();

    const listed = await storefrontRequest(
      `/store/orders/${orderId}/gift-cards`,
      key,
      { headers: { "x-guest-token": guestToken } }
    );
    expect(listed.status).toBe(200);
    expect(listed.headers.get("cache-control")).toContain("no-store");
    const rawList = await listed.text();
    expect(rawList).not.toContain(
      normalizeGiftCardCode(issued.code!)
    );
    expect(rawList).not.toContain("codeCiphertext");
    const listedBody = JSON.parse(rawList) as {
      giftCards: {
        id: string;
        codeLast4: string;
        revealAvailable: boolean;
      }[];
    };
    expect(listedBody.giftCards).toHaveLength(1);
    expect(listedBody.giftCards[0]).toMatchObject({
      id: issued.giftCard.id,
      codeLast4: normalizeGiftCardCode(issued.code!).slice(-4),
      revealAvailable: true,
    });

    const revealed = await storefrontRequest(
      `/store/orders/${orderId}/gift-cards/${issued.giftCard.id}/reveal`,
      key,
      {
        method: "POST",
        headers: { "x-guest-token": guestToken },
      }
    );
    expect(revealed.status).toBe(200);
    expect(revealed.headers.get("cache-control")).toContain("no-store");
    const revealedBody = (await revealed.json()) as { code: string };
    expect(normalizeGiftCardCode(revealedBody.code)).toBe(
      normalizeGiftCardCode(issued.code!)
    );

    const wrongToken = await storefrontRequest(
      `/store/orders/${orderId}/gift-cards/${issued.giftCard.id}/reveal`,
      key,
      {
        method: "POST",
        headers: { "x-guest-token": "wrong-token" },
      }
    );
    expect(wrongToken.status).toBe(404);
  });

  test("gift-card order reads are scoped to the signed-in owner and store", async () => {
    const key = await publishableKey("gift-card-limiter@example.com");
    const ownerCookie = await signUpAndSignIn(
      "gift-card-owner@example.com"
    );
    const ensured = await storefrontRequest("/store/customer", key, {
      method: "POST",
      headers: { cookie: ownerCookie },
    });
    expect(ensured.status).toBe(200);
    const owner = (await ensured.json()) as {
      customer: { id: string };
    };

    const orderId = "ord_gift_card_owner";
    await db.insert(order).values({
      id: orderId,
      storeId,
      customerId: owner.customer.id,
      cartId: "cart_gift_card_owner",
      displayId: 9_003,
      currencyCode: "usd",
      status: "completed",
      paymentStatus: "captured",
    });
    const issued = await createGiftCardForStore(
      db,
      storeId,
      { amount: 1_500, currencyCode: "usd", orderId },
      { encryptionKey: TEST_ENCRYPTION_KEY }
    );

    await db.insert(store).values({
      id: "str_other_order",
      name: "Other order store",
      handle: "other-order-store",
    });
    await db.insert(order).values({
      id: "ord_gift_card_other_store",
      storeId: "str_other_order",
      cartId: "cart_gift_card_other_store",
      displayId: 9_004,
      currencyCode: "usd",
      status: "completed",
      paymentStatus: "captured",
      guestToken: "other-store-token",
    });
    // A card from another store pointing at this order must never leak in.
    // Insert it directly: the issuance service now rejects cross-store refs,
    // but legacy/imported rows still need store-scoped reads.
    const crossStoreCard = await seedGiftCard(
      db,
      "str_other_order",
      500
    );
    await db
      .update(giftCard)
      .set({ orderId })
      .where(eq(giftCard.id, crossStoreCard.id));

    const crossStoreOrder = await storefrontRequest(
      "/store/orders/ord_gift_card_other_store/gift-cards",
      key,
      { headers: { "x-guest-token": "other-store-token" } }
    );
    expect(crossStoreOrder.status).toBe(404);

    const own = await storefrontRequest(
      `/store/orders/${orderId}/gift-cards`,
      key,
      { headers: { cookie: ownerCookie } }
    );
    expect(own.status).toBe(200);
    const ownBody = (await own.json()) as {
      giftCards: { id: string; revealAvailable: boolean }[];
    };
    expect(ownBody.giftCards).toHaveLength(1);
    expect(ownBody.giftCards[0]?.id).toBe(issued.giftCard.id);

    const otherCookie = await signUpAndSignIn(
      "gift-card-other@example.com"
    );
    const wrongMembership = await storefrontRequest(
      `/store/orders/${orderId}/gift-cards`,
      key,
      { headers: { cookie: otherCookie } }
    );
    expect(wrongMembership.status).toBe(404);
  });

  test("replays a redemption after the card is disabled or expired", async () => {
    const input = {
      code,
      amount: 1_000,
      idempotencyKey: "gift-card-redeem-after-disable",
    };
    const first = await applyGiftCardToCart(db, storeId, cartId, input);
    expect(first.giftCardTotal).toBe(1_000);
    expect((await readCard(cardId)).balance).toBe(1_000);

    await db
      .update(giftCard)
      .set({ status: "disabled" })
      .where(eq(giftCard.id, cardId));

    const afterDisable = await applyGiftCardToCart(db, storeId, cartId, input);
    expect(afterDisable.giftCardTotal).toBe(1_000);
    expect((await readCard(cardId)).balance).toBe(1_000);

    await expect(
      applyGiftCardToCart(db, storeId, cartId, {
        code,
        amount: 500,
        idempotencyKey: "gift-card-new-key-while-disabled",
      })
    ).rejects.toMatchObject({ type: "invalid_data" });

    await db
      .update(giftCard)
      .set({ status: "active", expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(giftCard.id, cardId));

    const afterExpiry = await applyGiftCardToCart(db, storeId, cartId, input);
    expect(afterExpiry.giftCardTotal).toBe(1_000);
    expect((await readCard(cardId)).balance).toBe(1_000);

    await expect(
      applyGiftCardToCart(db, storeId, cartId, {
        code,
        amount: 500,
        idempotencyKey: "gift-card-new-key-while-expired",
      })
    ).rejects.toMatchObject({ type: "invalid_data" });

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

  test("rejects applying the same card twice to one cart", async () => {
    await applyGiftCardToCart(db, storeId, cartId, { code, amount: 1_000 });

    await expect(
      applyGiftCardToCart(db, storeId, cartId, { code, amount: 500 })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_already_applied",
    });

    expect((await readCard(cardId)).balance).toBe(1_000);
    expect((await getCartForStore(db, storeId, cartId)).giftCardTotal).toBe(
      1_000
    );
    expect(await giftCardPaymentsFor(cartId)).toHaveLength(1);

    // Removing the tender makes the same card applicable again.
    await removeGiftCardFromCart(db, storeId, cartId, cardId);
    const reapplied = await applyGiftCardToCart(db, storeId, cartId, {
      code,
      amount: 500,
    });
    expect(reapplied.giftCardTotal).toBe(500);
    expect(reapplied.giftCards).toHaveLength(1);
    expect((await readCard(cardId)).balance).toBe(1_500);
  });

  test("concurrent applies of the same card credit once and reject the duplicate", async () => {
    const first = pauseBatch(db);
    const second = pauseBatch(db);
    const run = (paused: ReturnType<typeof pauseBatch>) =>
      applyGiftCardToCart(paused.proxy, storeId, cartId, {
        code,
        amount: 1_000,
      }).then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason) => ({ status: "rejected" as const, reason })
      );
    const firstApply = run(first);
    const secondApply = run(second);
    // Both callers finished their pre-reads before either batch runs.
    await Promise.all([first.arrived, second.arrived]);
    first.release();
    second.release();
    const results = await Promise.all([firstApply, secondApply]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      1
    );
    const rejected = results.filter((result) => result.status === "rejected");
    expect(rejected).toHaveLength(1);
    if (rejected[0].status === "rejected") {
      expect(rejected[0].reason).toMatchObject({ type: "conflict" });
    }

    expect((await readCard(cardId)).balance).toBe(1_000);
    const cart = await getCartForStore(db, storeId, cartId);
    expect(cart.giftCardTotal).toBe(1_000);
    expect(cart.giftCards).toHaveLength(1);
    expect(await giftCardPaymentsFor(cartId)).toHaveLength(1);
    const redeemRows = await db
      .select()
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          eq(giftCardTransaction.type, "redeem")
        )
      );
    expect(redeemRows).toHaveLength(1);
  });

  test("enforces at most five active gift-card tenders per cart", async () => {
    const cards = [];
    for (let index = 0; index < 6; index += 1) {
      cards.push(await seedGiftCard(db, storeId, 500));
    }

    for (let index = 0; index < 5; index += 1) {
      await applyGiftCardToCart(db, storeId, cartId, {
        code: cards[index].code,
        amount: 500,
      });
    }
    expect((await getCartForStore(db, storeId, cartId)).giftCardTotal).toBe(
      2_500
    );
    expect((await getCartForStore(db, storeId, cartId)).giftCards).toHaveLength(
      5
    );

    await expect(
      applyGiftCardToCart(db, storeId, cartId, {
        code: cards[5].code,
        amount: 500,
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_limit",
    });
    expect((await readCard(cards[5].id)).balance).toBe(500);
    expect((await getCartForStore(db, storeId, cartId)).giftCards).toHaveLength(
      5
    );

    // Removing one tender frees a slot.
    await removeGiftCardFromCart(db, storeId, cartId, cards[0].id);
    const afterRemoval = await applyGiftCardToCart(db, storeId, cartId, {
      code: cards[5].code,
      amount: 500,
    });
    expect(afterRemoval.giftCardTotal).toBe(2_500);
    expect(afterRemoval.giftCards).toHaveLength(5);
    expect((await readCard(cards[5].id)).balance).toBe(0);
  });

  test("checkout completion aborts a concurrent cart removal", async () => {
    const target = await checkoutCart(1);
    const big = await seedGiftCard(db, storeId, 4_000);
    await applyGiftCardToCart(db, storeId, target, { code: big.code });
    expect((await readCard(big.id)).balance).toBe(0);

    const paused = pauseBatch(db);
    const removalOutcome = removeGiftCardFromCart(
      paused.proxy,
      storeId,
      target,
      big.id
    ).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason) => ({ status: "rejected" as const, reason })
    );
    // Removal finished its pre-reads and is waiting to commit.
    await paused.arrived;

    const completed = await completeCartForStore(db, storeId, target, {
      requestPath: `/store/carts/${target}/complete`,
      requestMethod: "POST",
    });
    paused.release();

    const outcome = await removalOutcome;
    expect(outcome.status).toBe("rejected");
    if (outcome.status === "rejected") {
      expect(outcome.reason).toMatchObject({ type: "conflict" });
    }

    // Checkout won: the card was not credited and the tender is intact.
    expect((await readCard(big.id)).balance).toBe(0);
    expect((await getCartForStore(db, storeId, target)).giftCardTotal).toBe(
      4_000
    );
    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.cartId, target)
        )
      );
    expect(collection.orderId).toBe(completed.id);
    expect(collection.authorizedAmount).toBe(4_000);
    expect(collection.capturedAmount).toBe(4_000);
    const payments = await giftCardPaymentsFor(target);
    expect(payments).toHaveLength(1);
    expect(payments[0].canceledAt).toBeNull();
  });

  test("checkout completion aborts a concurrent apply after pre-read", async () => {
    const target = await checkoutCart(1);
    const cardA = await seedGiftCard(db, storeId, 4_000);
    await applyGiftCardToCart(db, storeId, target, { code: cardA.code });
    expect((await readCard(cardA.id)).balance).toBe(0);

    const checkoutPaused = pauseBatch(db);
    const checkoutOutcome = completeCartForStore(
      checkoutPaused.proxy,
      storeId,
      target,
      {
        requestPath: `/store/carts/${target}/complete`,
        requestMethod: "POST",
      }
    ).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason) => ({ status: "rejected" as const, reason })
    );
    // Checkout finished its pre-reads and is waiting to materialize.
    await checkoutPaused.arrived;

    // Grow the cart after checkout's pre-read so the second card can pass
    // its own pre-read, then pause that apply's batch too.
    await addLineItemToCart(db, storeId, target, {
      variantId,
      quantity: 1,
    } as never);
    const cardB = await seedGiftCard(db, storeId, 4_000);
    const applyPaused = pauseBatch(db);
    const applyOutcome = applyGiftCardToCart(
      applyPaused.proxy,
      storeId,
      target,
      { code: cardB.code, amount: 4_000 }
    ).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason) => ({ status: "rejected" as const, reason })
    );
    await applyPaused.arrived;

    checkoutPaused.release();
    const checkoutResult = await checkoutOutcome;
    expect(checkoutResult.status).toBe("fulfilled");
    applyPaused.release();
    const applyResult = await applyOutcome;
    expect(applyResult.status).toBe("rejected");
    if (applyResult.status === "rejected") {
      expect(applyResult.reason).toMatchObject({ type: "conflict" });
    }

    // Checkout won: the second card was never debited or recorded.
    expect((await readCard(cardB.id)).balance).toBe(4_000);
    expect((await readCard(cardA.id)).balance).toBe(0);
    expect((await getCartForStore(db, storeId, target)).giftCardTotal).toBe(
      4_000
    );
    expect(await giftCardPaymentsFor(target)).toHaveLength(1);

    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.cartId, target)
        )
      );
    expect(collection.orderId).toBeTruthy();
    expect(collection.authorizedAmount).toBe(4_000);
    expect(collection.capturedAmount).toBe(4_000);
    expect(collection.refundedAmount).toBe(0);
    const [orderRow] = await db
      .select()
      .from(order)
      .where(eq(order.cartId, target));
    expect(orderRow.id).toBe(collection.orderId);
    expect(orderRow.paymentStatus).toBe("captured");
  });
});
