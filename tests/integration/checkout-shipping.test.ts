import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";

import {
  addCartShippingMethod,
  addLineItemToCart,
  applyCartPromotion,
  authorizePaymentSessionForStore,
  cart as cartTable,
  cartLineItem,
  cartPromotion,
  cartShippingMethod,
  completeCartForStore,
  createCartForStore,
  createCommerceDatabase,
  createPaymentCollectionForStore,
  createPaymentSessionForStore,
  createPromotionForStore,
  getCartForStore,
  order as orderTable,
  price,
  priceSet,
  productVariant,
  productVariantPriceSet,
  setCartCustomer,
  updateCartForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import {
  createPaymentCollectionSchema,
  createPaymentSessionSchema,
  createPromotionSchema,
} from "../../packages/api-schemas/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

let db: CommerceDatabase;
let storeId = "";
let regionId = "";
let variantId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  regionId = seeded.regionId;
  variantId = seeded.variantId;
});

async function openCart() {
  const cart = await createCartForStore(db, storeId, [], {
    regionId: regionId,
    currencyCode: "usd",
    email: "buyer@example.com",
  });
  await updateCartForStore(db, storeId, cart.id, {
    shippingAddress: {
      address1: "1 Test Street",
      city: "Testville",
      countryCode: "US",
    },
  });
  return await addLineItemToCart(db, storeId, cart.id, {
    variantId: variantId,
    quantity: 1,
  });
}

/** A shippable, fully authorized cart ready for checkout races. */
async function openAuthorizedCheckoutCart() {
  const cart = await openCart();
  await addCartShippingMethod(db, storeId, cart.id, {
    name: "Standard",
    amount: 0,
    isTaxInclusive: false,
  });
  const collection = await createPaymentCollectionForStore(
    db,
    storeId,
    createPaymentCollectionSchema.parse({ cartId: cart.id })
  );
  const session = await createPaymentSessionForStore(
    db,
    storeId,
    collection.id,
    createPaymentSessionSchema.parse({ providerId: "manual" })
  );
  await authorizePaymentSessionForStore(
    db,
    storeId,
    session.sessions[0]!.id
  );
  return cart;
}

async function seedFreeVariant(): Promise<string> {
  const freeVariantId = "var_free";
  await db.batch([
    db.insert(productVariant).values({
      id: freeVariantId,
      storeId,
      productId: "prod_test",
      title: "Free variant",
      manageInventory: false,
    }),
    db.insert(priceSet).values({
      id: "pset_free",
      storeId,
    }),
    db.insert(productVariantPriceSet).values({
      variantId: freeVariantId,
      priceSetId: "pset_free",
    }),
    db.insert(price).values({
      id: "price_free",
      storeId,
      priceSetId: "pset_free",
      currencyCode: "usd",
      amount: 0,
    }),
  ]);
  return freeVariantId;
}

async function seedPromotion(code = "RACE10"): Promise<void> {
  await createPromotionForStore(
    db,
    storeId,
    createPromotionSchema.parse({
      code,
      status: "active",
      applicationMethod: {
        type: "percentage",
        targetType: "order",
        value: 10,
      },
    })
  );
}

/**
 * Pauses the first statement matching the pattern right before it executes.
 * This lets a test finish the racing operation's pre-reads, commit a competing
 * write, and then release the statement to prove the in-batch guard holds.
 */
function gateStatement(pattern: RegExp): {
  db: CommerceDatabase;
  arrived: Promise<void>;
  release: () => void;
} {
  let signalArrived!: () => void;
  const arrived = new Promise<void>((resolve) => {
    signalArrived = resolve;
  });
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let matched = false;

  const client = new Proxy(env.DB as any, {
    get(target, property, receiver) {
      if (property === "prepare") {
        return (sqlText: string) => {
          const statement = target.prepare(sqlText);
          if (matched || !pattern.test(sqlText)) {
            return statement;
          }
          matched = true;
          return new Proxy(statement, {
            get(stmtTarget, stmtProperty, stmtReceiver) {
              if (stmtProperty === "bind") {
                return (...values: unknown[]) => {
                  const bound = stmtTarget.bind(...values);
                  return new Proxy(bound, {
                    get(boundTarget, boundProperty, boundReceiver) {
                      if (
                        boundProperty === "all" ||
                        boundProperty === "run" ||
                        boundProperty === "raw" ||
                        boundProperty === "first"
                      ) {
                        return async (...args: unknown[]) => {
                          signalArrived();
                          await gate;
                          const method = Reflect.get(
                            boundTarget,
                            boundProperty,
                            boundTarget
                          );
                          return await method.apply(boundTarget, args);
                        };
                      }
                      const value = Reflect.get(
                        boundTarget,
                        boundProperty,
                        boundTarget
                      );
                      return typeof value === "function"
                        ? value.bind(boundTarget)
                        : value;
                    },
                  });
                };
              }
              const value = Reflect.get(stmtTarget, stmtProperty, stmtTarget);
              return typeof value === "function"
                ? value.bind(stmtTarget)
                : value;
            },
          });
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  return {
    db: createCommerceDatabase(client as D1Database),
    arrived,
    release: releaseGate,
  };
}

/** Pauses the first db.batch call until release(), after its pre-reads. */
function gateBatch(database: any): {
  db: CommerceDatabase;
  arrived: Promise<void>;
  release: () => void;
} {
  let signalArrived!: () => void;
  const arrived = new Promise<void>((resolve) => {
    signalArrived = resolve;
  });
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const proxy = new Proxy(database, {
    get(target, property, receiver) {
      if (property === "batch") {
        return async (statements: any[]) => {
          signalArrived();
          await gate;
          return await target.batch(statements);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { db: proxy, arrived, release: releaseGate };
}

const CHECKOUT_CLAIM_PATTERN =
  /update\s+"cart"\s+set\s+"metadata"\s*=\s*json_set/i;

describe("checkout shipping requirement", () => {
  test("rejects a shippable cart without a shipping method", async () => {
    const cart = await openCart();
    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
      })
    ).rejects.toMatchObject({
      type: "invalid_data",
      message: "A shipping method is required before checkout",
    });
  });

  test("completes once a shipping method is present", async () => {
    const cart = await openCart();
    await db
      .update(cartLineItem)
      .set({ unitPrice: 0 })
      .where(eq(cartLineItem.id, cart.items[0].id));
    await addCartShippingMethod(db, storeId, cart.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });

    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(order.total).toBe(0);
    expect(order.items).toHaveLength(1);
  });

  test("digital-only carts do not need a shipping method", async () => {
    const cart = await openCart();
    await db
      .update(cartLineItem)
      .set({ requiresShipping: false, unitPrice: 0 })
      .where(eq(cartLineItem.id, cart.items[0].id));

    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(order.total).toBe(0);
    expect(order.shippingMethods).toHaveLength(0);
  });

  test("gift cards are exempt even when the line flags shipping", async () => {
    const cart = await openCart();
    await db
      .update(cartLineItem)
      .set({ isGiftcard: true, unitPrice: 0 })
      .where(eq(cartLineItem.id, cart.items[0].id));

    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(order.total).toBe(0);
  });
});

describe("checkout cart claim lifecycle", () => {
  test("reclaims a stale checkout claim and clears its completed_at marker", async () => {
    const cart = await openAuthorizedCheckoutCart();
    const crashedAt = Date.now() - 10 * 60 * 1000;
    const current = await getCartForStore(db, storeId, cart.id);
    await db
      .update(cartTable)
      .set({
        completedAt: new Date(crashedAt),
        metadata: {
          ...current.metadata,
          checkoutClaim: { at: crashedAt, token: "cartclaim_crashed" },
        },
      })
      .where(eq(cartTable.id, cart.id));

    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(order.total).toBe(4_000);
    expect(order.items).toHaveLength(1);
    expect(order.metadata.checkoutClaim).toBeUndefined();

    const [cartRow] = await db
      .select({
        completedAt: cartTable.completedAt,
        metadata: cartTable.metadata,
      })
      .from(cartTable)
      .where(eq(cartTable.id, cart.id));
    expect(cartRow.completedAt).not.toBeNull();
    expect(cartRow.completedAt!.getTime()).toBeGreaterThan(crashedAt);
    expect(cartRow.metadata?.checkoutClaim).toBeUndefined();

    // Completed carts with an existing order stay idempotent.
    const retry = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(retry.id).toBe(order.id);
    expect(retry.guestToken).toBe(order.guestToken);
    expect(
      await db.select().from(orderTable).where(eq(orderTable.cartId, cart.id))
    ).toHaveLength(1);
  });

  test("refuses a live checkout claim and a completed cart without a claim", async () => {
    const claimedCart = await openAuthorizedCheckoutCart();
    const claimAt = Date.now();
    const current = await getCartForStore(db, storeId, claimedCart.id);
    await db
      .update(cartTable)
      .set({
        completedAt: new Date(claimAt),
        metadata: {
          ...current.metadata,
          checkoutClaim: { at: claimAt, token: "cartclaim_live" },
        },
      })
      .where(eq(cartTable.id, claimedCart.id));

    await expect(
      completeCartForStore(db, storeId, claimedCart.id, {
        requestPath: `/store/carts/${claimedCart.id}/complete`,
        requestMethod: "POST",
      })
    ).rejects.toMatchObject({
      type: "conflict",
      message: "A checkout for this cart is already in progress",
    });
    const [stillClaimed] = await db
      .select({
        completedAt: cartTable.completedAt,
        metadata: cartTable.metadata,
      })
      .from(cartTable)
      .where(eq(cartTable.id, claimedCart.id));
    expect(stillClaimed.completedAt?.getTime()).toBe(claimAt);
    expect(stillClaimed.metadata?.checkoutClaim).toMatchObject({
      token: "cartclaim_live",
    });

    const legacyCart = await openAuthorizedCheckoutCart();
    const legacyAt = Date.now() - 30 * 60 * 1000;
    await db
      .update(cartTable)
      .set({ completedAt: new Date(legacyAt) })
      .where(eq(cartTable.id, legacyCart.id));
    await expect(
      completeCartForStore(db, storeId, legacyCart.id, {
        requestPath: `/store/carts/${legacyCart.id}/complete`,
        requestMethod: "POST",
      })
    ).rejects.toMatchObject({
      type: "conflict",
      message: "Cart is already completed",
    });
    const [legacyRow] = await db
      .select({ completedAt: cartTable.completedAt })
      .from(cartTable)
      .where(eq(cartTable.id, legacyCart.id));
    expect(legacyRow.completedAt?.getTime()).toBe(legacyAt);
    expect(await db.select().from(orderTable)).toHaveLength(0);
  });

  test("releases the checkout claim when validation fails", async () => {
    const cart = await openCart();
    await db
      .update(cartLineItem)
      .set({ unitPrice: 0 })
      .where(eq(cartLineItem.id, cart.items[0].id));
    await addCartShippingMethod(db, storeId, cart.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });

    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
        validateCheckout: async () => {
          throw new Error("blocked by policy");
        },
      })
    ).rejects.toThrow("blocked by policy");

    const afterFailure = await getCartForStore(db, storeId, cart.id);
    expect(afterFailure.completedAt).toBeNull();
    expect(afterFailure.metadata.checkoutClaim).toBeUndefined();
    expect(await db.select().from(orderTable)).toHaveLength(0);

    // The released claim leaves the cart fully editable again.
    const updated = await updateCartForStore(db, storeId, cart.id, {
      email: "released@example.com",
    });
    expect(updated.email).toBe("released@example.com");
    const completed = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(completed.email).toBe("released@example.com");
  });

  test("releases the checkout claim when payment is not ready", async () => {
    const cart = await openCart();
    await addCartShippingMethod(db, storeId, cart.id, {
      name: "Standard",
      amount: 0,
      isTaxInclusive: false,
    });

    await expect(
      completeCartForStore(db, storeId, cart.id, {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const afterFailure = await getCartForStore(db, storeId, cart.id);
    expect(afterFailure.completedAt).toBeNull();
    expect(afterFailure.metadata.checkoutClaim).toBeUndefined();
    expect(await db.select().from(orderTable)).toHaveLength(0);

    // The cart is open for mutation and can be paid and completed on retry.
    await updateCartForStore(db, storeId, cart.id, {
      email: "paid@example.com",
    });
    const collection = await createPaymentCollectionForStore(
      db,
      storeId,
      createPaymentCollectionSchema.parse({ cartId: cart.id })
    );
    const session = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      createPaymentSessionSchema.parse({ providerId: "manual" })
    );
    await authorizePaymentSessionForStore(
      db,
      storeId,
      session.sessions[0]!.id
    );
    const completed = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(completed.total).toBe(4_000);
    expect(completed.email).toBe("paid@example.com");
  });
});

describe("checkout claim race closure", () => {
  test("a line-item add before the checkout claim is included in the order", async () => {
    const cart = await openAuthorizedCheckoutCart();
    const freeVariantId = await seedFreeVariant();
    const checkoutGate = gateStatement(CHECKOUT_CLAIM_PATTERN);
    const checkoutPromise = completeCartForStore(
      checkoutGate.db,
      storeId,
      cart.id,
      {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
      }
    );
    await checkoutGate.arrived;

    const mutated = await addLineItemToCart(db, storeId, cart.id, {
      variantId: freeVariantId,
      quantity: 1,
    });
    expect(mutated.items).toHaveLength(2);

    checkoutGate.release();
    const order = await checkoutPromise;
    expect(order.items).toHaveLength(2);
    expect(order.items.map((item) => item.variantId)).toContain(freeVariantId);
    expect(order.total).toBe(4_000);

    const lines = await db
      .select()
      .from(cartLineItem)
      .where(
        and(
          eq(cartLineItem.storeId, storeId),
          eq(cartLineItem.cartId, cart.id)
        )
      );
    expect(lines).toHaveLength(2);
    expect(order.metadata.checkoutClaim).toBeUndefined();
  });

  test("a line-item add racing a checkout claim conflicts and is not lost", async () => {
    const cart = await openAuthorizedCheckoutCart();
    const freeVariantId = await seedFreeVariant();
    const addGate = gateStatement(/insert into "cart_line_item"/i);
    const addPromise = addLineItemToCart(addGate.db, storeId, cart.id, {
      variantId: freeVariantId,
      quantity: 1,
    });
    await addGate.arrived;

    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    addGate.release();

    await expect(addPromise).rejects.toMatchObject({
      type: "conflict",
      message: "Cart is already completed",
    });
    expect(order.items).toHaveLength(1);
    expect(order.items[0]?.variantId).toBe(variantId);
    const lines = await db
      .select()
      .from(cartLineItem)
      .where(
        and(
          eq(cartLineItem.storeId, storeId),
          eq(cartLineItem.cartId, cart.id)
        )
      );
    expect(lines).toHaveLength(1);
  });

  test("a shipping method added before the checkout claim is included in the order", async () => {
    const cart = await openAuthorizedCheckoutCart();
    const checkoutGate = gateStatement(CHECKOUT_CLAIM_PATTERN);
    const checkoutPromise = completeCartForStore(
      checkoutGate.db,
      storeId,
      cart.id,
      {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
      }
    );
    await checkoutGate.arrived;

    const mutated = await addCartShippingMethod(db, storeId, cart.id, {
      name: "Express",
      amount: 0,
      isTaxInclusive: false,
    });
    expect(mutated.shippingMethods).toHaveLength(2);

    checkoutGate.release();
    const order = await checkoutPromise;
    expect(order.shippingMethods).toHaveLength(2);
    expect(order.shippingMethods.map((method) => method.name)).toContain(
      "Express"
    );
    const methods = await db
      .select()
      .from(cartShippingMethod)
      .where(
        and(
          eq(cartShippingMethod.storeId, storeId),
          eq(cartShippingMethod.cartId, cart.id)
        )
      );
    expect(methods).toHaveLength(2);
  });

  test("a shipping method racing a checkout claim conflicts and is not lost", async () => {
    const cart = await openAuthorizedCheckoutCart();
    const addGate = gateStatement(/insert into "cart_shipping_method"/i);
    const addPromise = addCartShippingMethod(addGate.db, storeId, cart.id, {
      name: "Express",
      amount: 0,
      isTaxInclusive: false,
    });
    await addGate.arrived;

    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    addGate.release();

    await expect(addPromise).rejects.toMatchObject({
      type: "conflict",
      message: "Cart is already completed",
    });
    expect(order.shippingMethods).toHaveLength(1);
    expect(order.shippingMethods[0]?.name).toBe("Standard");
    const methods = await db
      .select()
      .from(cartShippingMethod)
      .where(
        and(
          eq(cartShippingMethod.storeId, storeId),
          eq(cartShippingMethod.cartId, cart.id)
        )
      );
    expect(methods).toHaveLength(1);
  });

  test("a promotion applied before the checkout claim is included in the order", async () => {
    const cart = await openAuthorizedCheckoutCart();
    await seedPromotion();
    const checkoutGate = gateStatement(CHECKOUT_CLAIM_PATTERN);
    const checkoutPromise = completeCartForStore(
      checkoutGate.db,
      storeId,
      cart.id,
      {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
      }
    );
    await checkoutGate.arrived;

    const mutated = await applyCartPromotion(db, storeId, cart.id, {
      code: "RACE10",
    });
    expect(mutated.discountTotal).toBe(400);

    checkoutGate.release();
    const order = await checkoutPromise;
    expect(order.discountTotal).toBe(400);
    expect(order.total).toBe(3_600);
    const links = await db
      .select()
      .from(cartPromotion)
      .where(
        and(
          eq(cartPromotion.storeId, storeId),
          eq(cartPromotion.cartId, cart.id)
        )
      );
    expect(links).toHaveLength(1);
  });

  test("a promotion racing a checkout claim conflicts and is not lost", async () => {
    const cart = await openAuthorizedCheckoutCart();
    await seedPromotion();
    const applyGate = gateStatement(/insert into "cart_promotion"/i);
    const applyPromise = applyCartPromotion(applyGate.db, storeId, cart.id, {
      code: "RACE10",
    });
    await applyGate.arrived;

    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    applyGate.release();

    await expect(applyPromise).rejects.toMatchObject({
      type: "conflict",
      message: "Cart is already completed",
    });
    expect(order.discountTotal).toBe(0);
    expect(order.total).toBe(4_000);
    const links = await db
      .select()
      .from(cartPromotion)
      .where(
        and(
          eq(cartPromotion.storeId, storeId),
          eq(cartPromotion.cartId, cart.id)
        )
      );
    expect(links).toHaveLength(0);
  });

  test("a customer email update before the checkout claim rejects the stale checkout and is reflected on retry", async () => {
    const cart = await openAuthorizedCheckoutCart();
    const checkoutGate = gateStatement(CHECKOUT_CLAIM_PATTERN);
    const checkoutPromise = completeCartForStore(
      checkoutGate.db,
      storeId,
      cart.id,
      {
        requestPath: `/store/carts/${cart.id}/complete`,
        requestMethod: "POST",
      }
    );
    await checkoutGate.arrived;

    // Ensure the header mutation advances updated_at past the checkout
    // snapshot so the guarded claim observes the change.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const mutated = await setCartCustomer(db, storeId, cart.id, {
      email: "race@example.com",
    });
    expect(mutated.email).toBe("race@example.com");

    checkoutGate.release();
    await expect(checkoutPromise).rejects.toMatchObject({ type: "conflict" });
    expect(await db.select().from(orderTable)).toHaveLength(0);

    // The failed attempt released its claim; a fresh retry snapshots the
    // mutation instead of losing it.
    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    expect(order.email).toBe("race@example.com");
  });

  test("a customer update racing a checkout claim conflicts and is not lost", async () => {
    const cart = await openAuthorizedCheckoutCart();
    const updateGate = gateBatch(db);
    const updatePromise = setCartCustomer(updateGate.db, storeId, cart.id, {
      email: "late@example.com",
    });
    await updateGate.arrived;

    const order = await completeCartForStore(db, storeId, cart.id, {
      requestPath: `/store/carts/${cart.id}/complete`,
      requestMethod: "POST",
    });
    updateGate.release();

    await expect(updatePromise).rejects.toMatchObject({
      type: "conflict",
      message: "Cart is already completed",
    });
    expect(order.email).toBe("buyer@example.com");
    const cartRead = await getCartForStore(db, storeId, cart.id);
    expect(cartRead.email).toBe("buyer@example.com");
  });
});
