import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  addDraftShippingMethodForStore,
  addLineItemToCart,
  addOrderEditActionForStore,
  adjustCustomerStatsOnEdit,
  authorizePaymentSessionForStore,
  capturePaymentForStore,
  confirmOrderChangeForStore,
  archiveOrderForStore,
  campaign,
  cancelOrderForStore,
  cartLineItem,
  completeCartForStore,
  confirmOrderEditForStore,
  convertDraftOrderForStore,
  createCartForStore,
  createClaimForStore,
  createDraftOrderForStore,
  createExchangeForStore,
  createOrderEditForStore,
  createPaymentCollectionForStore,
  createPaymentSessionForStore,
  createReturnForStore,
  currency,
  customer,
  customerStats,
  deleteOrderForStore,
  getClaimForStore,
  getCustomerStats,
  getExchangeForStore,
  getOrderById,
  getReturnForStore,
  fulfillment as fulfillmentTable,
  handlePaymentWebhookEvent,
  inventoryItem,
  inventoryLevel,
  order as orderTable,
  orderLineItemAdjustment,
  orderReturn as orderReturnTable,
  orderSummary,
  outboxEvent,
  payment,
  paymentCollection,
  price,
  productVariant,
  productVariantInventoryItem,
  promotion,
  rebuildCustomerStatsForStore,
  receiveClaimForStore,
  receiveExchangeForStore,
  receiveReturnForStore,
  recordCustomerStatsOnOrder,
  refundClaimForStore,
  refundExchangeForStore,
  refundPaymentForStore,
  refundReturnForStore,
  region,
  reservationItem,
  reverseCustomerStatsOnCancel,
  stockLocation,
  store,
  storeCurrency,
  updateDraftOrderForStore,
  type CommerceDatabase,
  type PaymentWebhookEvent,
} from "../../packages/commerce/src/index.ts";
import {
  capturePaymentSchema,
  createClaimSchema,
  createPaymentSessionSchema,
  createReturnSchema,
  receiveClaimSchema,
  receiveExchangeSchema,
  receiveReturnSchema,
  refundClaimSchema,
  refundExchangeSchema,
  refundPaymentSchema,
  refundReturnSchema,
} from "../../packages/api-schemas/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import { resetDatabase, seedPricedVariant } from "./helpers";

let db: CommerceDatabase;
let storeId = "";
let regionId = "";
let variantId = "";
let collectionSeq = 0;

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  regionId = seeded.regionId;
  variantId = seeded.variantId;
  collectionSeq = 0;

  // The stats default-currency rule reads the store's default currency.
  await db.insert(storeCurrency).values({
    id: "stcur_usd",
    storeId,
    currencyCode: "usd",
    isDefault: true,
  });
});

async function seedCustomer(id: string): Promise<string> {
  await db.insert(customer).values({
    id,
    storeId,
    email: `${id}@example.com`,
  });
  return id;
}

interface CheckoutOptions {
  customerId?: string;
  quantity?: number;
  regionId?: string;
  idempotencyKey?: string;
}

/**
 * Checkout requires an authorized payment collection for a positive total;
 * this seeds the same collection row the payment flow would have written.
 */
async function openCheckoutCart(options: CheckoutOptions = {}) {
  const cart = await createCartForStore(db, storeId, [], {
    regionId: options.regionId ?? regionId,
    customerId: options.customerId,
    email: "buyer@example.com",
  });
  const priced = await addLineItemToCart(db, storeId, cart.id, {
    variantId,
    quantity: options.quantity ?? 1,
  });
  const lineId = priced.items[0]!.id;
  await db
    .update(cartLineItem)
    .set({ requiresShipping: false })
    .where(
      and(eq(cartLineItem.storeId, storeId), eq(cartLineItem.id, lineId))
    );

  if (priced.total > 0) {
    collectionSeq += 1;
    await db.insert(paymentCollection).values({
      id: `paycol_stats_${collectionSeq}`,
      storeId,
      cartId: cart.id,
      currencyCode: priced.currencyCode,
      amount: priced.total,
      authorizedAmount: priced.total,
      status: "authorized",
    });
  }

  return cart;
}

async function enableInventory(stockedQuantity = 10): Promise<void> {
  await db
    .update(productVariant)
    .set({ manageInventory: true, allowBackorder: false })
    .where(eq(productVariant.id, variantId));
  await db.insert(inventoryItem).values({
    id: "iitem_stats",
    storeId,
    sku: "SKU-STATS",
  });
  await db.insert(stockLocation).values({
    id: "sloc_stats",
    storeId,
    name: "Main",
  });
  await db.insert(productVariantInventoryItem).values({
    variantId,
    inventoryItemId: "iitem_stats",
    requiredQuantity: 1,
  });
  await db.insert(inventoryLevel).values({
    id: "ilev_stats",
    storeId,
    inventoryItemId: "iitem_stats",
    locationId: "sloc_stats",
    stockedQuantity,
  });
}

async function completeCheckout(
  cart: { id: string },
  idempotencyKey?: string
) {
  return await completeCartForStore(db, storeId, cart.id, {
    requestPath: `/store/carts/${cart.id}/complete`,
    requestMethod: "POST",
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });
}

async function checkoutOrder(options: CheckoutOptions = {}) {
  const cart = await openCheckoutCart(options);
  return await completeCheckout(cart, options.idempotencyKey);
}

/**
 * Real checkout with an authorized and captured manual payment collection, so
 * refunds/returns/claims exercise the payment-bookkeeping paths end to end.
 */
async function checkoutPaidOrder(options: CheckoutOptions = {}) {
  const cart = await createCartForStore(db, storeId, [], {
    regionId: options.regionId ?? regionId,
    customerId: options.customerId,
    email: "buyer@example.com",
  });
  const priced = await addLineItemToCart(db, storeId, cart.id, {
    variantId,
    quantity: options.quantity ?? 1,
  });
  const lineId = priced.items[0]!.id;
  await db
    .update(cartLineItem)
    .set({ requiresShipping: false })
    .where(
      and(eq(cartLineItem.storeId, storeId), eq(cartLineItem.id, lineId))
    );

  const collection = await createPaymentCollectionForStore(db, storeId, {
    cartId: cart.id,
  });
  const awaiting = await createPaymentSessionForStore(
    db,
    storeId,
    collection.id,
    createPaymentSessionSchema.parse({ providerId: "manual" })
  );
  const authorized = await authorizePaymentSessionForStore(
    db,
    storeId,
    awaiting.sessions[0]!.id
  );
  const paymentId = authorized.payments[0]!.id;
  const order = await completeCheckout(cart, options.idempotencyKey);
  await capturePaymentForStore(
    db,
    storeId,
    paymentId,
    capturePaymentSchema.parse({
      amount: order.total,
      idempotencyKey: `cap-stats-${order.id}`,
    })
  );
  return { order, paymentId, collectionId: collection.id };
}

async function convertDraft(
  customerId: string,
  payment: "manual" | "pending"
) {
  const draft = await createDraftOrderForStore(db, storeId, {
    regionId,
    currencyCode: "usd",
    customerId,
    email: "buyer@example.com",
  });
  await addLineItemToCart(db, storeId, draft.order.cartId, {
    variantId,
    quantity: 1,
  });
  await updateDraftOrderForStore(db, storeId, draft.order.id, {
    shippingAddress: {
      firstName: "Buyer",
      address1: "10 Test Ave",
      city: "Test",
      countryCode: "us",
    },
  });
  await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
    name: "Standard",
    amount: 0,
    isTaxInclusive: false,
  });
  return await convertDraftOrderForStore(db, storeId, draft.order.id, {
    payment,
  });
}

async function seedSecondStoreOrder(): Promise<void> {
  const otherStoreId = "str_other";
  await db.batch([
    db.insert(store).values({
      id: otherStoreId,
      name: "Other store",
      handle: "other-store",
    }),
    db.insert(storeCurrency).values({
      id: "stcur_other",
      storeId: otherStoreId,
      currencyCode: "usd",
      isDefault: true,
    }),
    db.insert(customer).values({
      id: "cus_other",
      storeId: otherStoreId,
      email: "other@example.com",
    }),
    db.insert(orderTable).values({
      id: "ord_other",
      storeId: otherStoreId,
      cartId: "cart_other",
      displayId: 1,
      customerId: "cus_other",
      currencyCode: "usd",
      status: "pending",
    }),
    db.insert(orderSummary).values({
      id: "osum_other",
      storeId: otherStoreId,
      orderId: "ord_other",
      version: 1,
      totals: { total: 7_000 } as never,
    }),
  ] as never);
}

async function seedPromotionUsage(orderId: string, itemId: string) {
  await db.batch([
    db.insert(campaign).values({
      id: "camp_fence",
      storeId,
      name: "Fence campaign",
      budgetType: "spend",
      budgetUsed: 500,
    }),
    db.insert(promotion).values({
      id: "promo_fence",
      storeId,
      campaignId: "camp_fence",
      used: 2,
      status: "active",
    }),
    db.insert(orderLineItemAdjustment).values({
      id: "olia_fence",
      storeId,
      orderId,
      itemId,
      promotionId: "promo_fence",
      amount: 100,
    }),
  ] as never);
}

function interceptFirstBatch(
  real: CommerceDatabase,
  onBatch: (items: unknown[]) => Promise<unknown>
): CommerceDatabase {
  let intercepted = false;
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === "batch") {
        return async (items: unknown[]) => {
          if (!intercepted) {
            intercepted = true;
            return await onBatch(items);
          }
          return await target.batch(items as never);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as CommerceDatabase;
}
describe("customer stats maintenance", () => {
  test("checkout counts the buyer's order", async () => {
    const customerId = await seedCustomer("cus_stats_checkout");

    const order = await checkoutOrder({ customerId });
    expect(order.customerId).toBe(customerId);
    expect(order.total).toBeGreaterThan(0);

    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: order.total,
    });
    const stats = await getCustomerStats(db, storeId, customerId);
    expect(stats.firstOrderAt).not.toBeNull();
    expect(stats.lastOrderAt).not.toBeNull();

    // Guest checkout has no customer and never creates a stats row.
    await checkoutOrder();
    expect(await db.select().from(customerStats)).toHaveLength(1);
  });

  test("cancel reverses the contribution exactly once", async () => {
    const customerId = await seedCustomer("cus_stats_cancel");
    const order = await checkoutOrder({ customerId });

    await cancelOrderForStore(db, storeId, order.id);

    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
      firstOrderAt: null,
      lastOrderAt: null,
    });

    // A second cancel is rejected before the hook runs.
    await expect(
      cancelOrderForStore(db, storeId, order.id)
    ).rejects.toMatchObject({ type: "conflict" });

    // Even a direct repeat reverse cannot drive the counters negative.
    await reverseCustomerStatsOnCancel(db, storeId, order.id);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
    });
  });

  test("repeat reverse recomputes instead of subtracting again", async () => {
    const customerId = await seedCustomer("cus_stats_repeat_reverse");
    const first = await checkoutOrder({ customerId });
    const second = await checkoutOrder({ customerId });

    await cancelOrderForStore(db, storeId, first.id);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: second.total,
    });

    // A repeated reverse (or a racing duplicate cancel) must not subtract the
    // first order a second time.
    await reverseCustomerStatsOnCancel(db, storeId, first.id);
    await reverseCustomerStatsOnCancel(db, storeId, first.id);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: second.total,
    });

    await cancelOrderForStore(db, storeId, second.id);
    await reverseCustomerStatsOnCancel(db, storeId, second.id);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
      firstOrderAt: null,
      lastOrderAt: null,
    });
  });

  test("concurrent double cancel has one winner and stable stats", async () => {
    const customerId = await seedCustomer("cus_stats_race");
    const order = await checkoutOrder({ customerId });

    const results = await Promise.allSettled([
      cancelOrderForStore(db, storeId, order.id),
      cancelOrderForStore(db, storeId, order.id),
    ]);
    expect(results.filter((entry) => entry.status === "fulfilled")).toHaveLength(
      1
    );
    expect(results.filter((entry) => entry.status === "rejected")).toHaveLength(
      1
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
    });
  });

  test("a post-commit read failure does not roll back the cancel", async () => {
    const customerId = await seedCustomer("cus_stats_read_failure");
    const order = await checkoutOrder({ customerId });

    // Delegate to the real database until the cancel batch commits; the next
    // read (getOrderById) fails, mimicking a transient post-commit error.
    let committed = false;
    const failingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "batch") {
          const run = target.batch.bind(target) as (
            ...args: unknown[]
          ) => Promise<unknown>;
          return async (...args: unknown[]) => {
            const result = await run(...args);
            committed = true;
            return result;
          };
        }
        if (prop === "select") {
          const select = target.select.bind(target) as (
            ...args: unknown[]
          ) => unknown;
          return (...args: unknown[]) => {
            if (committed) {
              throw new Error("post-commit read failed");
            }
            return select(...args);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as CommerceDatabase;

    await expect(
      cancelOrderForStore(failingDb, storeId, order.id)
    ).rejects.toThrow("post-commit read failed");

    const [row] = await db
      .select({ status: orderTable.status, canceledAt: orderTable.canceledAt })
      .from(orderTable)
      .where(eq(orderTable.id, order.id));
    expect(row?.status).toBe("canceled");
    expect(row?.canceledAt).not.toBeNull();
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
    });
  });

  test("a stale cancel claim resumes and finalizes exactly once", async () => {
    await enableInventory();
    const customerId = await seedCustomer("cus_stats_resume_cancel");
    const order = await checkoutOrder({ customerId });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: order.total,
    });
    const [resumeCollection] = await db
      .select()
      .from(paymentCollection)
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.orderId, order.id)
        )
      );
    await db.insert(payment).values({
      id: "pay_stats_resume",
      storeId,
      paymentCollectionId: resumeCollection!.id,
      amount: order.total,
      currencyCode: "usd",
      providerId: "manual",
    });

    // Simulate a worker dying after claiming the cancel: the order is marked
    // canceled, but the final batch (fulfillment, stock, stats, outbox) never
    // ran. The claim is old enough to be treated as abandoned.
    const staleClaimAt = new Date(Date.now() - 61_000);
    await db
      .update(orderTable)
      .set({
        status: "canceled",
        canceledAt: staleClaimAt,
        updatedAt: staleClaimAt,
      })
      .where(eq(orderTable.id, order.id));
    const [claimed] = await db
      .select({
        status: orderTable.status,
        fulfillmentStatus: orderTable.fulfillmentStatus,
      })
      .from(orderTable)
      .where(eq(orderTable.id, order.id));
    expect(claimed?.status).toBe("canceled");
    expect(claimed?.fulfillmentStatus).not.toBe("canceled");

    const finalized = await cancelOrderForStore(db, storeId, order.id);
    expect(finalized.status).toBe("canceled");
    expect(finalized.fulfillmentStatus).toBe("canceled");
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
    });

    const reservations = await db
      .select()
      .from(reservationItem)
      .where(
        and(
          eq(reservationItem.storeId, storeId),
          eq(reservationItem.lineItemId, order.items[0]!.id)
        )
      );
    expect(reservations.length).toBeGreaterThan(0);
    expect(reservations.every((row) => row.deletedAt !== null)).toBe(true);
    const [level] = await db
      .select()
      .from(inventoryLevel)
      .where(eq(inventoryLevel.id, "ilev_stats"));
    expect(level?.reservedQuantity).toBe(0);

    // Payment/collection finalization also survived the crash and resume.
    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.orderId, order.id)
        )
      );
    expect(collection?.status).toBe("canceled");
    expect(collection?.authorizedAmount).toBe(0);
    const [canceledPayment] = await db
      .select()
      .from(payment)
      .where(eq(payment.id, "pay_stats_resume"));
    expect(canceledPayment?.canceledAt).not.toBeNull();

    // Finalized claims are no longer resumable.
    await expect(
      cancelOrderForStore(db, storeId, order.id)
    ).rejects.toMatchObject({ type: "conflict" });
    const canceledEvents = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "order.canceled"),
          eq(outboxEvent.aggregateId, order.id)
        )
      );
    expect(canceledEvents).toHaveLength(1);
  });

  test("stale owner rollback cannot undo a reclaimed finalized cancel", async () => {
    const customerId = await seedCustomer("cus_stats_fence_rollback");
    const order = await checkoutOrder({ customerId });
    await seedPromotionUsage(order.id, order.items[0]!.id);

    const staleDb = interceptFirstBatch(db, async () => {
      // The lease expires while the original owner stalls.
      await db
        .update(orderTable)
        .set({ updatedAt: new Date(Date.now() - 61_000) })
        .where(eq(orderTable.id, order.id));
      // A new owner reclaims and finalizes everything.
      await cancelOrderForStore(db, storeId, order.id);
      // The stale owner's batch fails, triggering its rollback path.
      throw new Error("stale owner batch failed");
    });

    await expect(
      cancelOrderForStore(staleDb, storeId, order.id)
    ).rejects.toThrow("stale owner batch failed");

    const [row] = await db
      .select({
        status: orderTable.status,
        fulfillmentStatus: orderTable.fulfillmentStatus,
      })
      .from(orderTable)
      .where(eq(orderTable.id, order.id));
    expect(row?.status).toBe("canceled");
    expect(row?.fulfillmentStatus).toBe("canceled");
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
    });

    const [promotionRow] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, "promo_fence"));
    expect(promotionRow?.used).toBe(1);
    const [campaignRow] = await db
      .select()
      .from(campaign)
      .where(eq(campaign.id, "camp_fence"));
    expect(campaignRow?.budgetUsed).toBe(400);
    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "order.canceled"),
          eq(outboxEvent.aggregateId, order.id)
        )
      );
    expect(events).toHaveLength(1);
  });

  test("a stale owner batch cannot double-apply side effects", async () => {
    const customerId = await seedCustomer("cus_stats_fence_double");
    const order = await checkoutOrder({ customerId });
    await seedPromotionUsage(order.id, order.items[0]!.id);

    const staleDb = interceptFirstBatch(db, async (items) => {
      await db
        .update(orderTable)
        .set({ updatedAt: new Date(Date.now() - 61_000) })
        .where(eq(orderTable.id, order.id));
      await cancelOrderForStore(db, storeId, order.id);
      // Let the stale owner's batch execute after the new owner finalized.
      return await db.batch(items as never);
    });

    await expect(
      cancelOrderForStore(staleDb, storeId, order.id)
    ).rejects.toMatchObject({
      type: "conflict",
      message: "Order cancellation was taken over by another request",
    });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
    });

    const [promotionRow] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, "promo_fence"));
    expect(promotionRow?.used).toBe(1);
    const [campaignRow] = await db
      .select()
      .from(campaign)
      .where(eq(campaign.id, "camp_fence"));
    expect(campaignRow?.budgetUsed).toBe(400);
    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "order.canceled"),
          eq(outboxEvent.aggregateId, order.id)
        )
      );
    expect(events).toHaveLength(1);
  });

  test("stale owner batch after reclaim but before finalization is a fenced no-op", async () => {
    const customerId = await seedCustomer("cus_stats_fence_prefinalize");
    const order = await checkoutOrder({ customerId });
    await seedPromotionUsage(order.id, order.items[0]!.id);

    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.orderId, order.id)
        )
      );
    await db.insert(payment).values({
      id: "pay_stats_fence_prefinalize",
      storeId,
      paymentCollectionId: collection!.id,
      amount: order.total,
      currencyCode: "usd",
      providerId: "manual",
    });

    // B's resumed cancel reclaims the stale lease, then holds right before its
    // finalization batch so A's stale batch can run in between.
    let signalBReached!: () => void;
    const bReached = new Promise<void>((resolve) => {
      signalBReached = resolve;
    });
    let releaseB!: () => void;
    const bReleased = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    let gatedB = false;
    const bDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "batch") {
          return async (items: unknown[]) => {
            if (!gatedB) {
              gatedB = true;
              signalBReached();
              await bReleased;
            }
            return await target.batch(items as never);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as CommerceDatabase;

    let bFinalize: Promise<unknown> | undefined;
    const staleDb = interceptFirstBatch(db, async (items) => {
      const [claimed] = await db
        .select({ updatedAt: orderTable.updatedAt })
        .from(orderTable)
        .where(eq(orderTable.id, order.id));
      // Lease expired while A stalled; make sure the clock is strictly past
      // A's claim token before B reclaims so the tokens cannot collide.
      await db
        .update(orderTable)
        .set({ updatedAt: new Date(Date.now() - 61_000) })
        .where(eq(orderTable.id, order.id));
      while (Date.now() <= claimed!.updatedAt.getTime()) {
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      bFinalize = cancelOrderForStore(bDb, storeId, order.id);
      await bReached;

      // A's stale batch runs while B owns the claim but has not finalized.
      const staleResults = (await db.batch(items as never)) as Array<{
        meta?: { changes?: number };
      }>;

      const [midRow] = await db
        .select({
          status: orderTable.status,
          fulfillmentStatus: orderTable.fulfillmentStatus,
        })
        .from(orderTable)
        .where(eq(orderTable.id, order.id));
      expect(midRow?.status).toBe("canceled");
      expect(midRow?.fulfillmentStatus).not.toBe("canceled");
      expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
        ordersCount: 1,
        totalSpent: order.total,
      });
      const midEvents = await db
        .select()
        .from(outboxEvent)
        .where(
          and(
            eq(outboxEvent.storeId, storeId),
            eq(outboxEvent.eventType, "order.canceled"),
            eq(outboxEvent.aggregateId, order.id)
          )
        );
      expect(midEvents).toHaveLength(0);
      const [midPromotion] = await db
        .select()
        .from(promotion)
        .where(eq(promotion.id, "promo_fence"));
      expect(midPromotion?.used).toBe(2);
      const [midCampaign] = await db
        .select()
        .from(campaign)
        .where(eq(campaign.id, "camp_fence"));
      expect(midCampaign?.budgetUsed).toBe(500);
      const [midPayment] = await db
        .select()
        .from(payment)
        .where(eq(payment.id, "pay_stats_fence_prefinalize"));
      expect(midPayment?.canceledAt).toBeNull();
      expect(staleResults[0]?.meta?.changes).toBe(0);

      // Let B finalize its reclaimed claim once.
      releaseB();
      await bFinalize;
      return staleResults;
    });

    await expect(
      cancelOrderForStore(staleDb, storeId, order.id)
    ).rejects.toMatchObject({
      type: "conflict",
      message: "Order cancellation was taken over by another request",
    });

    const [row] = await db
      .select({
        status: orderTable.status,
        fulfillmentStatus: orderTable.fulfillmentStatus,
      })
      .from(orderTable)
      .where(eq(orderTable.id, order.id));
    expect(row?.status).toBe("canceled");
    expect(row?.fulfillmentStatus).toBe("canceled");
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
    });
    const [promotionRow] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, "promo_fence"));
    expect(promotionRow?.used).toBe(1);
    const [campaignRow] = await db
      .select()
      .from(campaign)
      .where(eq(campaign.id, "camp_fence"));
    expect(campaignRow?.budgetUsed).toBe(400);
    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "order.canceled"),
          eq(outboxEvent.aggregateId, order.id)
        )
      );
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({
      order_id: order.id,
      canceled_payments: 1,
    });
    const [canceledPayment] = await db
      .select()
      .from(payment)
      .where(eq(payment.id, "pay_stats_fence_prefinalize"));
    expect(canceledPayment?.canceledAt).not.toBeNull();
  });

  test("validation failures happen before the cancel claim", async () => {
    const customerId = await seedCustomer("cus_stats_preclaim");
    const order = await checkoutOrder({ customerId });
    await db.insert(fulfillmentTable).values({
      id: "ful_shipped_stats",
      storeId,
      orderId: order.id,
      shippedAt: new Date(),
    });

    await expect(
      cancelOrderForStore(db, storeId, order.id)
    ).rejects.toMatchObject({
      type: "conflict",
      message: "Cancel or return shipped fulfillments before canceling the order",
    });
    const [before] = await db
      .select({
        status: orderTable.status,
        fulfillmentStatus: orderTable.fulfillmentStatus,
      })
      .from(orderTable)
      .where(eq(orderTable.id, order.id));
    expect(before?.status).toBe("pending");
    expect(before?.fulfillmentStatus).not.toBe("canceled");
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: order.total,
    });

    // Once the blocker is gone the order is still cancellable (no stuck claim).
    await db
      .delete(fulfillmentTable)
      .where(eq(fulfillmentTable.id, "ful_shipped_stats"));
    const canceled = await cancelOrderForStore(db, storeId, order.id);
    expect(canceled.status).toBe("canceled");
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
    });
  });

  test("edit confirm applies only the total delta", async () => {
    const customerId = await seedCustomer("cus_stats_edit");
    const order = await checkoutOrder({ customerId });

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0]!.id,
      quantity: 2,
    });
    const afterIncrease = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(afterIncrease.total).toBe(order.total * 2);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: afterIncrease.total,
    });

    const secondEdit = await createOrderEditForStore(
      db,
      storeId,
      afterIncrease.id
    );
    await addOrderEditActionForStore(db, storeId, secondEdit.change.id, {
      action: "set_quantity",
      itemId: secondEdit.cart.items[0]!.id,
      quantity: 1,
    });
    const afterDecrease = await confirmOrderEditForStore(
      db,
      storeId,
      secondEdit.change.id,
      { expectedVersion: afterIncrease.version }
    );
    expect(afterDecrease.total).toBe(order.total);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: afterDecrease.total,
    });
  });

  test("edit with a zero total delta leaves the stats row untouched", async () => {
    const customerId = await seedCustomer("cus_stats_zero_edit");
    const order = await checkoutOrder({ customerId });
    const frozen = new Date("2026-01-01T00:00:00Z");
    await db
      .update(customerStats)
      .set({ updatedAt: frozen })
      .where(
        and(
          eq(customerStats.storeId, storeId),
          eq(customerStats.customerId, customerId)
        )
      );

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_email",
      email: "changed@example.com",
    });
    const after = await confirmOrderEditForStore(db, storeId, edit.change.id, {
      expectedVersion: order.version,
    });

    expect(after.total).toBe(order.total);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: order.total,
      updatedAt: frozen.toISOString(),
    });
  });

  test("stale edit versions cannot move the stats", async () => {
    const customerId = await seedCustomer("cus_stats_stale_edit");
    const order = await checkoutOrder({ customerId });

    expect(
      await adjustCustomerStatsOnEdit(db, storeId, order.id, 5_000, {
        expectedVersion: order.version + 9,
      })
    ).toBe(false);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: order.total,
    });
  });

  test("non-default currency orders count but do not add to total spent", async () => {
    const customerId = await seedCustomer("cus_stats_currency");
    await db.batch([
      db.insert(currency).values({
        code: "eur",
        symbol: "EUR",
        symbolNative: "EUR",
        name: "Euro",
        decimalDigits: 2,
      }),
      db.insert(storeCurrency).values({
        id: "stcur_eur",
        storeId,
        currencyCode: "eur",
        isDefault: false,
      }),
      db.insert(region).values({
        id: "reg_eur",
        storeId,
        name: "EU",
        currencyCode: "eur",
      }),
      db.insert(price).values({
        id: "price_eur",
        storeId,
        priceSetId: "pset_test",
        currencyCode: "eur",
        amount: 6_000,
      }),
    ] as never);

    const usdOrder = await checkoutOrder({ customerId });
    const eurOrder = await checkoutOrder({ customerId, regionId: "reg_eur" });
    expect(eurOrder.currencyCode).toBe("eur");
    expect(eurOrder.total).toBe(6_000);

    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 2,
      totalSpent: usdOrder.total,
    });

    // An edit to the non-default-currency order changes the order total but
    // never the default-currency spend.
    const edit = await createOrderEditForStore(db, storeId, eurOrder.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0]!.id,
      quantity: 2,
    });
    const edited = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: eurOrder.version }
    );
    expect(edited.total).toBe(12_000);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 2,
      totalSpent: usdOrder.total,
    });

    await cancelOrderForStore(db, storeId, edited.id);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: usdOrder.total,
    });

    await cancelOrderForStore(db, storeId, usdOrder.id);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
    });
  });

  test("rebuild recomputes from countable orders", async () => {
    const customerA = await seedCustomer("cus_stats_rebuild_a");
    const customerB = await seedCustomer("cus_stats_rebuild_b");

    const first = await checkoutOrder({ customerId: customerA });
    const second = await checkoutOrder({ customerId: customerA, quantity: 2 });
    const canceled = await checkoutOrder({ customerId: customerB });
    await cancelOrderForStore(db, storeId, canceled.id);
    await checkoutOrder();

    // Corrupt the materialized row; rebuild must ignore it.
    await db
      .update(customerStats)
      .set({ ordersCount: 99, totalSpent: 1 })
      .where(
        and(
          eq(customerStats.storeId, storeId),
          eq(customerStats.customerId, customerA)
        )
      );

    const result = await rebuildCustomerStatsForStore(db, storeId);
    expect(result).toEqual({ customers: 1, orders: 2 });

    expect(await getCustomerStats(db, storeId, customerA)).toMatchObject({
      ordersCount: 2,
      totalSpent: first.total + second.total,
    });
    expect(await getCustomerStats(db, storeId, customerB)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
    });
    expect(await db.select().from(customerStats)).toHaveLength(1);
  });

  test("archived canceled orders stay excluded", async () => {
    const customerId = await seedCustomer("cus_stats_archive_canceled");
    const first = await checkoutOrder({ customerId });
    const second = await checkoutOrder({ customerId });

    await cancelOrderForStore(db, storeId, first.id);
    await archiveOrderForStore(db, storeId, first.id);

    // cancel -> archive must not resurrect the order in the aggregates, and a
    // later cancel of another order must recompute from the same predicate.
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: second.total,
    });
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 1,
    });

    await cancelOrderForStore(db, storeId, second.id);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
    });
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 0,
      orders: 0,
    });
  });

  test("deleting an archived completed order reverses its stats", async () => {
    const customerId = await seedCustomer("cus_stats_delete");
    const completed = await convertDraft(customerId, "manual");
    expect(completed.status).toBe("completed");
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: completed.total,
    });

    await archiveOrderForStore(db, storeId, completed.id);
    await deleteOrderForStore(db, storeId, completed.id);

    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
      firstOrderAt: null,
      lastOrderAt: null,
    });
  });

  test("draft conversion records manual and pending orders", async () => {
    const customerId = await seedCustomer("cus_stats_draft");

    const manual = await convertDraft(customerId, "manual");
    expect(manual.status).toBe("completed");
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: manual.total,
    });

    const pending = await convertDraft(customerId, "pending");
    expect(pending.status).toBe("pending");
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 2,
      totalSpent: manual.total + pending.total,
    });
  });

  test("exchange confirmation applies the order total delta to stats", async () => {
    const customerId = await seedCustomer("cus_stats_exchange");
    const order = await checkoutOrder({ customerId });

    const exchange = await createExchangeForStore(db, storeId, order.id, {
      returnItems: [{ id: order.items[0]!.id, quantity: 1 }],
      additionalItems: [{ variantId, quantity: 1 }],
    });
    const change = await confirmOrderChangeForStore(
      db,
      storeId,
      exchange.orderChangeId!,
      "admin_exchange"
    );
    expect(change.status).toBe("confirmed");

    const after = await getOrderById(db, storeId, order.id);
    expect(after.total).toBeGreaterThan(order.total);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: after.total,
    });

    // The increment must agree with a full recompute, not drift from it.
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 1,
    });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: after.total,
    });
  });

  test("exchange deltas respect the default currency", async () => {
    const customerId = await seedCustomer("cus_stats_exchange_currency");
    await db.batch([
      db.insert(currency).values({
        code: "eur",
        symbol: "EUR",
        symbolNative: "EUR",
        name: "Euro",
        decimalDigits: 2,
      }),
      db.insert(storeCurrency).values({
        id: "stcur_eur",
        storeId,
        currencyCode: "eur",
        isDefault: false,
      }),
      db.insert(region).values({
        id: "reg_eur",
        storeId,
        name: "EU",
        currencyCode: "eur",
      }),
      db.insert(price).values({
        id: "price_eur",
        storeId,
        priceSetId: "pset_test",
        currencyCode: "eur",
        amount: 6_000,
      }),
    ] as never);

    const usdOrder = await checkoutOrder({ customerId });
    const eurOrder = await checkoutOrder({ customerId, regionId: "reg_eur" });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 2,
      totalSpent: usdOrder.total,
    });

    const exchange = await createExchangeForStore(db, storeId, eurOrder.id, {
      returnItems: [{ id: eurOrder.items[0]!.id, quantity: 1 }],
      additionalItems: [{ variantId, quantity: 1 }],
    });
    await confirmOrderChangeForStore(
      db,
      storeId,
      exchange.orderChangeId!,
      "admin_exchange"
    );
    const after = await getOrderById(db, storeId, eurOrder.id);
    expect(after.total).toBeGreaterThan(eurOrder.total);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 2,
      totalSpent: usdOrder.total,
    });
  });

  test("exchanges on canceled or archived orders cannot move the stats", async () => {
    const customerId = await seedCustomer("cus_stats_exchange_guard");
    const order = await checkoutOrder({ customerId });
    const exchange = await createExchangeForStore(db, storeId, order.id, {
      returnItems: [{ id: order.items[0]!.id, quantity: 1 }],
    });

    await cancelOrderForStore(db, storeId, order.id);
    const before = await getCustomerStats(db, storeId, customerId);
    await expect(
      confirmOrderChangeForStore(
        db,
        storeId,
        exchange.orderChangeId!,
        "admin_exchange"
      )
    ).rejects.toMatchObject({ type: "conflict" });

    await archiveOrderForStore(db, storeId, order.id);
    await expect(
      confirmOrderChangeForStore(
        db,
        storeId,
        exchange.orderChangeId!,
        "admin_exchange"
      )
    ).rejects.toMatchObject({ type: "conflict" });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: before.ordersCount,
      totalSpent: before.totalSpent,
    });
  });

  test("migration backfill reconstructs stats from existing orders", async () => {
    const customerId = await seedCustomer("cus_stats_backfill");
    const counted = await checkoutOrder({ customerId });
    const removed = await checkoutOrder({ customerId });
    await cancelOrderForStore(db, storeId, removed.id);
    await archiveOrderForStore(db, storeId, removed.id);
    await checkoutOrder();

    // Simulate a database that predates the materialization hooks.
    await db.delete(customerStats);

    const migration = env.TEST_MIGRATIONS.find((entry) =>
      entry.name.includes("customer_stats_backfill")
    );
    expect(migration).toBeDefined();
    const statements = migration!.queries
      .map((statement) => statement.trim())
      .filter(Boolean);

    // The backfill is idempotent: apply it twice.
    await env.DB.batch(statements.map((statement) => env.DB.prepare(statement)));
    await env.DB.batch(statements.map((statement) => env.DB.prepare(statement)));

    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: counted.total,
    });
    expect(await db.select().from(customerStats)).toHaveLength(1);
  });

  test("HTTP rebuild is admin-only and store scoped", async () => {
    const customerId = await seedCustomer("cus_stats_http");
    const order = await checkoutOrder({ customerId });
    await seedSecondStoreOrder();
    await rebuildCustomerStatsForStore(db, "str_other");

    const adminEmail = "stats-admin@example.com";
    const adminCookie = await signUpAndSignIn(adminEmail);
    await addStoreMember(storeId, adminEmail, "admin");

    const viewerEmail = "stats-viewer@example.com";
    const viewerCookie = await signUpAndSignIn(viewerEmail);
    await addStoreMember(storeId, viewerEmail, "viewer");

    async function rebuildRequest(cookie?: string): Promise<Response> {
      const headers = new Headers();
      if (cookie) {
        headers.set("cookie", cookie);
      }
      headers.set("x-store-id", storeId);
      return await app.request(
        "http://localhost/api/customer-stats/rebuild",
        { method: "POST", headers },
        env
      );
    }

    expect((await rebuildRequest()).status).toBe(401);
    expect((await rebuildRequest(viewerCookie)).status).toBe(404);

    const response = await rebuildRequest(adminCookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ customers: 1, orders: 1 });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: order.total,
    });
    // Only the requested store is rebuilt.
    expect(await getCustomerStats(db, "str_other", "cus_other")).toMatchObject(
      { ordersCount: 1, totalSpent: 7_000 }
    );
  });

  test("checkout retries with the same idempotency key count once", async () => {
    const customerId = await seedCustomer("cus_stats_retry");
    const cart = await openCheckoutCart({ customerId });
    const order = await completeCheckout(cart, "stats-retry-key");

    const replay = await completeCheckout(cart, "stats-retry-key");
    expect(replay.id).toBe(order.id);

    // A plain repeat on the completed cart also returns the existing order.
    const plain = await completeCheckout(cart);
    expect(plain.id).toBe(order.id);

    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: order.total,
    });
  });

  test("record is idempotent across sequential calls and matches rebuild", async () => {
    const customerId = await seedCustomer("cus_stats_record_seq");
    const first = await checkoutOrder({ customerId });
    const second = await checkoutOrder({ customerId, quantity: 2 });
    const canceled = await checkoutOrder({ customerId });
    await cancelOrderForStore(db, storeId, canceled.id);

    const snapshot = (
      stats: Awaited<ReturnType<typeof getCustomerStats>>
    ) => ({
      ordersCount: stats.ordersCount,
      totalSpent: stats.totalSpent,
      firstOrderAt: stats.firstOrderAt,
      lastOrderAt: stats.lastOrderAt,
    });
    const before = snapshot(await getCustomerStats(db, storeId, customerId));
    expect(before).toMatchObject({
      ordersCount: 2,
      totalSpent: first.total + second.total,
    });

    expect(await recordCustomerStatsOnOrder(db, storeId, first.id)).toBe(true);
    expect(await recordCustomerStatsOnOrder(db, storeId, first.id)).toBe(true);
    expect(snapshot(await getCustomerStats(db, storeId, customerId))).toEqual(
      before
    );

    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 2,
    });
    expect(snapshot(await getCustomerStats(db, storeId, customerId))).toEqual(
      before
    );
  });

  test("concurrent record calls converge on the rebuilt stats", async () => {
    const customerId = await seedCustomer("cus_stats_record_race");
    const first = await checkoutOrder({ customerId });
    const second = await checkoutOrder({ customerId, quantity: 2 });
    const canceled = await checkoutOrder({ customerId });
    await cancelOrderForStore(db, storeId, canceled.id);

    // Remove the materialized row so concurrent calls race on the insert too.
    await db
      .delete(customerStats)
      .where(
        and(
          eq(customerStats.storeId, storeId),
          eq(customerStats.customerId, customerId)
        )
      );

    const results = await Promise.all([
      recordCustomerStatsOnOrder(db, storeId, first.id),
      recordCustomerStatsOnOrder(db, storeId, second.id),
      recordCustomerStatsOnOrder(db, storeId, first.id),
      recordCustomerStatsOnOrder(db, storeId, second.id),
    ]);
    expect(results.every(Boolean)).toBe(true);

    const concurrent = await getCustomerStats(db, storeId, customerId);
    expect(concurrent).toMatchObject({
      ordersCount: 2,
      totalSpent: first.total + second.total,
    });

    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 2,
    });
    const rebuilt = await getCustomerStats(db, storeId, customerId);
    expect({
      ordersCount: concurrent.ordersCount,
      totalSpent: concurrent.totalSpent,
      firstOrderAt: concurrent.firstOrderAt,
      lastOrderAt: concurrent.lastOrderAt,
    }).toEqual({
      ordersCount: rebuilt.ordersCount,
      totalSpent: rebuilt.totalSpent,
      firstOrderAt: rebuilt.firstOrderAt,
      lastOrderAt: rebuilt.lastOrderAt,
    });
  });

  test("rejects customers that belong to another store", async () => {
    const customerId = await seedCustomer("cus_stats_cross_owner");
    const order = await checkoutOrder({ customerId });
    const before = await getCustomerStats(db, storeId, customerId);

    // Corrupt data: an order in another store points at this store's customer.
    await db.batch([
      db.insert(store).values({
        id: "str_cross",
        name: "Cross store",
        handle: "cross-store",
      }),
      db.insert(storeCurrency).values({
        id: "stcur_cross",
        storeId: "str_cross",
        currencyCode: "usd",
        isDefault: true,
      }),
      db.insert(orderTable).values({
        id: "ord_cross",
        storeId: "str_cross",
        cartId: "cart_cross",
        displayId: 1,
        customerId,
        currencyCode: "usd",
        status: "pending",
      }),
      db.insert(orderSummary).values({
        id: "osum_cross",
        storeId: "str_cross",
        orderId: "ord_cross",
        version: 1,
        totals: { total: 9_000 } as never,
      }),
      // A forged row the cross-store order must never be able to touch.
      db.insert(customerStats).values({
        storeId: "str_cross",
        customerId,
        ordersCount: 42,
        totalSpent: 9_999,
      }),
    ] as never);

    expect(
      await recordCustomerStatsOnOrder(db, "str_cross", "ord_cross")
    ).toBe(false);
    expect(
      await reverseCustomerStatsOnCancel(db, "str_cross", "ord_cross")
    ).toBe(false);
    expect(
      await adjustCustomerStatsOnEdit(db, "str_cross", "ord_cross", 1_000, {
        expectedVersion: 1,
      })
    ).toBe(false);

    // The legitimate row in the owning store is untouched.
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: before.ordersCount,
      totalSpent: before.totalSpent,
    });
    // The forged row in the other store is untouched too.
    expect(await getCustomerStats(db, "str_cross", customerId)).toMatchObject({
      ordersCount: 42,
      totalSpent: 9_999,
    });
  });

  test("rebuild is store scoped", async () => {
    const customerId = await seedCustomer("cus_stats_scope");
    const order = await checkoutOrder({ customerId });
    await seedSecondStoreOrder();

    const otherResult = await rebuildCustomerStatsForStore(db, "str_other");
    expect(otherResult).toEqual({ customers: 1, orders: 1 });
    expect(await getCustomerStats(db, "str_other", "cus_other")).toMatchObject(
      { ordersCount: 1, totalSpent: 7_000 }
    );

    await db
      .update(customerStats)
      .set({ ordersCount: 5, totalSpent: 5 })
      .where(
        and(
          eq(customerStats.storeId, storeId),
          eq(customerStats.customerId, customerId)
        )
      );

    const result = await rebuildCustomerStatsForStore(db, storeId);
    expect(result).toEqual({ customers: 1, orders: 1 });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: order.total,
    });
    // The other store's materialized row is untouched by this store's rebuild.
    expect(await getCustomerStats(db, "str_other", "cus_other")).toMatchObject(
      { ordersCount: 1, totalSpent: 7_000 }
    );
  });

  test("partial and full payment refunds reduce net spend and match rebuild", async () => {
    const customerId = await seedCustomer("cus_stats_refund_payment");
    const { order, paymentId } = await checkoutPaidOrder({
      customerId,
      quantity: 2,
    });
    const gross = order.total;
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross,
    });

    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({
        amount: 1_500,
        idempotencyKey: "stats-refund-partial-1",
      })
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 1_500,
    });

    // Replaying the same idempotency key must not reduce spend twice.
    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({
        amount: 1_500,
        idempotencyKey: "stats-refund-partial-1",
      })
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 1_500,
    });

    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({
        amount: 2_000,
        idempotencyKey: "stats-refund-partial-2",
      })
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 3_500,
    });

    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({
        amount: gross - 3_500,
        idempotencyKey: "stats-refund-full",
      })
    );
    const fullyRefunded = await getCustomerStats(db, storeId, customerId);
    expect(fullyRefunded).toMatchObject({
      ordersCount: 1,
      totalSpent: 0,
    });
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 1,
    });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: fullyRefunded.ordersCount,
      totalSpent: fullyRefunded.totalSpent,
      firstOrderAt: fullyRefunded.firstOrderAt,
      lastOrderAt: fullyRefunded.lastOrderAt,
    });
  });

  test("return manual and linked payment refunds combine without double counting", async () => {
    const customerId = await seedCustomer("cus_stats_return_refund");
    const { order, paymentId } = await checkoutPaidOrder({
      customerId,
      quantity: 2,
    });
    const gross = order.total;
    const lineId = order.items[0]!.id;

    const created = await createReturnForStore(
      db,
      storeId,
      order.id,
      createReturnSchema.parse({ items: [{ id: lineId, quantity: 1 }] })
    );
    await confirmOrderChangeForStore(
      db,
      storeId,
      created.orderChangeId!,
      "admin_stats"
    );
    const received = await receiveReturnForStore(
      db,
      storeId,
      created.id,
      receiveReturnSchema.parse({
        items: [{ id: created.items[0]!.id, quantity: 1 }],
      })
    );
    expect(received.status).toBe("received");

    await refundReturnForStore(
      db,
      storeId,
      created.id,
      refundReturnSchema.parse({ amount: 1_000 })
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 1_000,
    });

    await refundReturnForStore(
      db,
      storeId,
      created.id,
      refundReturnSchema.parse({
        amount: 1_200,
        paymentId,
        idempotencyKey: "stats-return-payment",
      })
    );
    const netted = await getCustomerStats(db, storeId, customerId);
    expect(netted).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 2_200,
    });
    expect((await getReturnForStore(db, storeId, created.id)).refundAmount).toBe(
      2_200
    );
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 1,
    });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: netted.ordersCount,
      totalSpent: netted.totalSpent,
    });
  });

  test("claim manual and linked payment refunds reduce net spend", async () => {
    const customerId = await seedCustomer("cus_stats_claim_refund");
    const { order, paymentId } = await checkoutPaidOrder({
      customerId,
      quantity: 2,
    });
    const gross = order.total;

    const created = await createClaimForStore(
      db,
      storeId,
      order.id,
      createClaimSchema.parse({
        items: [{ id: order.items[0]!.id, quantity: 1 }],
        type: "refund",
      })
    );
    await confirmOrderChangeForStore(
      db,
      storeId,
      created.orderChangeId!,
      "admin_stats"
    );
    await receiveClaimForStore(
      db,
      storeId,
      created.id,
      receiveClaimSchema.parse({
        items: [{ id: created.items[0]!.id, quantity: 1 }],
      })
    );
    await refundClaimForStore(
      db,
      storeId,
      created.id,
      refundClaimSchema.parse({ amount: 900 })
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 900,
    });

    await refundClaimForStore(
      db,
      storeId,
      created.id,
      refundClaimSchema.parse({
        amount: 700,
        paymentId,
        idempotencyKey: "stats-claim-payment",
      })
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 1_600,
    });
    expect((await getClaimForStore(db, storeId, created.id)).refundAmount).toBe(
      1_600
    );
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 1,
    });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 1_600,
    });
  });

  test("exchange after payment refund and manual exchange refund stay net", async () => {
    const customerId = await seedCustomer("cus_stats_exchange_refund");
    const { order, paymentId } = await checkoutPaidOrder({
      customerId,
      quantity: 2,
    });

    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({
        amount: 1_000,
        idempotencyKey: "stats-exchange-before",
      })
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: order.total - 1_000,
    });

    const exchange = await createExchangeForStore(db, storeId, order.id, {
      returnItems: [{ id: order.items[0]!.id, quantity: 1 }],
      additionalItems: [{ variantId, quantity: 1 }],
    });
    await confirmOrderChangeForStore(
      db,
      storeId,
      exchange.orderChangeId!,
      "admin_stats"
    );
    const afterConfirm = await getOrderById(db, storeId, order.id);
    expect(afterConfirm.total).toBeGreaterThan(order.total);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: afterConfirm.total - 1_000,
    });

    const currentExchange = await getExchangeForStore(
      db,
      storeId,
      exchange.id
    );
    await receiveExchangeForStore(
      db,
      storeId,
      exchange.id,
      receiveExchangeSchema.parse({
        items: [{ id: currentExchange.returnItems[0]!.id, quantity: 1 }],
      })
    );
    await refundExchangeForStore(
      db,
      storeId,
      exchange.id,
      refundExchangeSchema.parse({ amount: 800 })
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: afterConfirm.total - 1_800,
    });
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 1,
    });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: afterConfirm.total - 1_800,
    });
  });

  test("order edit after refund recomputes net spend consistently", async () => {
    const customerId = await seedCustomer("cus_stats_edit_refund");
    const { order, paymentId } = await checkoutPaidOrder({ customerId });
    await refundPaymentForStore(
      db,
      storeId,
      paymentId,
      refundPaymentSchema.parse({
        amount: 1_000,
        idempotencyKey: "stats-edit-before",
      })
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: order.total - 1_000,
    });

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0]!.id,
      quantity: 2,
    });
    const increased = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: increased.total - 1_000,
    });

    const secondEdit = await createOrderEditForStore(
      db,
      storeId,
      increased.id
    );
    await addOrderEditActionForStore(db, storeId, secondEdit.change.id, {
      action: "set_quantity",
      itemId: secondEdit.cart.items[0]!.id,
      quantity: 1,
    });
    const decreased = await confirmOrderEditForStore(
      db,
      storeId,
      secondEdit.change.id,
      { expectedVersion: increased.version }
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: decreased.total - 1_000,
    });
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 1,
    });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: decreased.total - 1_000,
    });
  });

  test("refund webhook success and reversal reduce and restore net spend idempotently", async () => {
    const customerId = await seedCustomer("cus_stats_refund_webhook");
    const { order, paymentId } = await checkoutPaidOrder({
      customerId,
      quantity: 2,
    });
    const gross = order.total;

    const created = await createReturnForStore(
      db,
      storeId,
      order.id,
      createReturnSchema.parse({
        items: [{ id: order.items[0]!.id, quantity: 1 }],
      })
    );
    await confirmOrderChangeForStore(
      db,
      storeId,
      created.orderChangeId!,
      "admin_stats"
    );
    await receiveReturnForStore(
      db,
      storeId,
      created.id,
      receiveReturnSchema.parse({
        items: [{ id: created.items[0]!.id, quantity: 1 }],
      })
    );
    await refundReturnForStore(
      db,
      storeId,
      created.id,
      refundReturnSchema.parse({ amount: 1_000 })
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 1_000,
    });

    const refundObject = {
      id: "re_stats_webhook",
      object: "refund",
      status: "succeeded",
      amount: 1_200,
      metadata: {
        store_id: storeId,
        payment_id: paymentId,
        refund_id: "ref_stats_webhook",
        return_id: created.id,
      },
    };
    const event = (
      id: string,
      type: string,
      status: string
    ): PaymentWebhookEvent => {
      const object = { ...refundObject, status };
      return {
        id,
        type,
        data: { object },
        raw: { id, type, data: { object } },
      };
    };

    await handlePaymentWebhookEvent(
      db,
      "stripe",
      event("evt_stats_refund_succeeded", "refund.created", "succeeded")
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 2_200,
    });
    expect((await getReturnForStore(db, storeId, created.id)).refundAmount).toBe(
      2_200
    );

    await handlePaymentWebhookEvent(
      db,
      "stripe",
      event("evt_stats_refund_failed", "refund.updated", "failed")
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 1_000,
    });
    expect((await getReturnForStore(db, storeId, created.id)).refundAmount).toBe(
      1_000
    );

    // Duplicate failure delivery is a no-op, and a late success restores the
    // payment refund contribution without disturbing the manual refund.
    await handlePaymentWebhookEvent(
      db,
      "stripe",
      event("evt_stats_refund_failed_retry", "refund.failed", "failed")
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 1_000,
    });

    await handlePaymentWebhookEvent(
      db,
      "stripe",
      event("evt_stats_refund_success_again", "refund.updated", "succeeded")
    );
    const netted = await getCustomerStats(db, storeId, customerId);
    expect(netted).toMatchObject({
      ordersCount: 1,
      totalSpent: gross - 2_200,
    });
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 1,
    });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: netted.ordersCount,
      totalSpent: netted.totalSpent,
    });
  });

  test("concurrent refund hooks and repeated records converge with rebuild", async () => {
    const customerId = await seedCustomer("cus_stats_refund_race");
    const { order, paymentId } = await checkoutPaidOrder({ customerId });

    await Promise.all([
      refundPaymentForStore(
        db,
        storeId,
        paymentId,
        refundPaymentSchema.parse({
          amount: 1_200,
          idempotencyKey: "stats-refund-race",
        })
      ),
      refundPaymentForStore(
        db,
        storeId,
        paymentId,
        refundPaymentSchema.parse({
          amount: 1_200,
          idempotencyKey: "stats-refund-race",
        })
      ),
    ]);

    const expected = order.total - 1_200;
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: expected,
    });

    expect(await recordCustomerStatsOnOrder(db, storeId, order.id)).toBe(true);
    expect(await recordCustomerStatsOnOrder(db, storeId, order.id)).toBe(true);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: expected,
    });

    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 1,
    });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 1,
      totalSpent: expected,
    });
  });

  test("guest refunds do not materialize stats and per-order net clamps at zero", async () => {
    const guest = await checkoutPaidOrder();
    expect(guest.order.customerId).toBeNull();
    await refundPaymentForStore(
      db,
      storeId,
      guest.paymentId,
      refundPaymentSchema.parse({
        amount: 1_000,
        idempotencyKey: "stats-guest-refund",
      })
    );
    expect(await db.select().from(customerStats)).toHaveLength(0);
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 0,
      orders: 0,
    });

    const customerId = await seedCustomer("cus_stats_clamp");
    const first = await checkoutPaidOrder({ customerId });
    const second = await checkoutPaidOrder({ customerId });
    const overRefund = first.order.total + 500;
    await db.insert(orderReturnTable).values({
      id: "ret_stats_over_refund",
      storeId,
      orderId: first.order.id,
      status: "received",
      refundAmount: overRefund,
      manualRefundAmount: overRefund,
      refundedAt: new Date(),
    });

    expect(
      await recordCustomerStatsOnOrder(db, storeId, first.order.id)
    ).toBe(true);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 2,
      totalSpent: second.order.total,
    });

    // Canceled return/claim/exchange rows do not deduct manual refunds.
    await db.insert(orderReturnTable).values({
      id: "ret_stats_canceled_refund",
      storeId,
      orderId: second.order.id,
      status: "canceled",
      refundAmount: second.order.total,
      manualRefundAmount: second.order.total,
      canceledAt: new Date(),
    });
    expect(
      await recordCustomerStatsOnOrder(db, storeId, second.order.id)
    ).toBe(true);
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 2,
      totalSpent: second.order.total,
    });
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 2,
    });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 2,
      totalSpent: second.order.total,
    });
  });

  test("refunds on non-default currency orders do not reduce default-currency spend", async () => {
    const customerId = await seedCustomer("cus_stats_refund_currency");
    await db.batch([
      db.insert(currency).values({
        code: "eur",
        symbol: "EUR",
        symbolNative: "EUR",
        name: "Euro",
        decimalDigits: 2,
      }),
      db.insert(storeCurrency).values({
        id: "stcur_eur",
        storeId,
        currencyCode: "eur",
        isDefault: false,
      }),
      db.insert(region).values({
        id: "reg_eur",
        storeId,
        name: "EU",
        currencyCode: "eur",
      }),
      db.insert(price).values({
        id: "price_eur",
        storeId,
        priceSetId: "pset_test",
        currencyCode: "eur",
        amount: 6_000,
      }),
    ] as never);

    const usd = await checkoutPaidOrder({ customerId });
    const eur = await checkoutPaidOrder({ customerId, regionId: "reg_eur" });
    expect(eur.order.currencyCode).toBe("eur");
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 2,
      totalSpent: usd.order.total,
    });

    await refundPaymentForStore(
      db,
      storeId,
      eur.paymentId,
      refundPaymentSchema.parse({
        amount: 1_000,
        idempotencyKey: "stats-eur-refund",
      })
    );
    await refundPaymentForStore(
      db,
      storeId,
      usd.paymentId,
      refundPaymentSchema.parse({
        amount: 1_000,
        idempotencyKey: "stats-usd-refund",
      })
    );
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 2,
      totalSpent: usd.order.total - 1_000,
    });
    expect(await rebuildCustomerStatsForStore(db, storeId)).toEqual({
      customers: 1,
      orders: 2,
    });
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: 2,
      totalSpent: usd.order.total - 1_000,
    });
  });
});
