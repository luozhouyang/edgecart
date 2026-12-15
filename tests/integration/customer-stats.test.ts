import { beforeEach, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";

import {
  addLineItemToCart,
  addOrderEditActionForStore,
  adjustCustomerStatsOnEdit,
  cancelOrderForStore,
  cartLineItem,
  completeCartForStore,
  confirmOrderEditForStore,
  createCartForStore,
  createOrderEditForStore,
  currency,
  customer,
  customerStats,
  getCustomerStats,
  order as orderTable,
  orderSummary,
  paymentCollection,
  price,
  rebuildCustomerStatsForStore,
  recordCustomerStatsOnOrder,
  region,
  reverseCustomerStatsOnCancel,
  store,
  storeCurrency,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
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
    ] as never);

    expect(
      await recordCustomerStatsOnOrder(db, "str_cross", "ord_cross")
    ).toBe(false);
    expect(
      await reverseCustomerStatsOnCancel(db, "str_cross", "ord_cross")
    ).toBe(false);
    expect(
      await adjustCustomerStatsOnEdit(db, "str_cross", "ord_cross", 1_000)
    ).toBe(false);

    // The legitimate row in the owning store is untouched.
    expect(await getCustomerStats(db, storeId, customerId)).toMatchObject({
      ordersCount: before.ordersCount,
      totalSpent: before.totalSpent,
    });
    expect(await getCustomerStats(db, "str_cross", customerId)).toMatchObject({
      ordersCount: 0,
      totalSpent: 0,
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
});
