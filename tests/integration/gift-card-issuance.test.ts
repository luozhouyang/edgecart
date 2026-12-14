import { beforeEach, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  cart,
  giftCard,
  issueGiftCardsForOrder,
  listGiftCardsForOrder,
  order,
  orderItem,
  orderLineItem,
  orderLineItemAdjustment,
  recordManualPaymentForStore,
  store,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

let db: any;
let storeId = "";
let sequence = 0;

interface SeedOrderOptions {
  quantity?: number;
  unitPrice?: number;
  paymentStatus?: "captured" | "authorized" | "not_paid" | "partially_captured";
  adjustments?: number[];
  isGiftcard?: boolean;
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
  Array<{ id: string; lineItemId: string | null; sequence: number | null }>
> {
  return await db
    .select()
    .from(giftCard)
    .where(and(eq(giftCard.storeId, storeId), eq(giftCard.orderId, orderId)));
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
});

describe("issueGiftCardsForOrder", () => {
  test("issues one card per purchased gift card unit after full capture", async () => {
    const { orderId, lineId } = await seedOrderWithLine({
      quantity: 2,
      unitPrice: 2_500,
    });

    const cards = await issueGiftCardsForOrder(db, storeId, orderId);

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

    await issueGiftCardsForOrder(db, storeId, orderId);
    const again = await issueGiftCardsForOrder(db, storeId, orderId);

    expect(again).toEqual([]);
    expect(await cardsForOrder(orderId)).toHaveLength(2);
  });

  test("allocates discounts per unit with the largest-remainder method", async () => {
    const { orderId } = await seedOrderWithLine({
      quantity: 3,
      unitPrice: 2_500,
      adjustments: [5_000],
    });

    const cards = await issueGiftCardsForOrder(db, storeId, orderId);

    const amounts = cards.map((card) => card.initialAmount).sort(
      (left, right) => left - right
    );
    // 3 x 2500 = 7500, minus a 5000 discount = 2500 across three cards.
    expect(amounts).toEqual([833, 833, 834]);
    expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(2_500);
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

    const cards = await issueGiftCardsForOrder(db, storeId, orderId);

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

    expect(await issueGiftCardsForOrder(db, storeId, orderId)).toEqual([]);
    expect(await cardsForOrder(orderId)).toHaveLength(0);

    await db
      .update(order)
      .set({ paymentStatus: "partially_captured" })
      .where(eq(order.id, orderId));
    expect(await issueGiftCardsForOrder(db, storeId, orderId)).toEqual([]);
    expect(await cardsForOrder(orderId)).toHaveLength(0);
  });

  test("does not issue for a removed line but issues newly added units", async () => {
    const { orderId, lineId, unitPrice } = await seedOrderWithLine({
      quantity: 1,
      unitPrice: 2_500,
    });
    await issueGiftCardsForOrder(db, storeId, orderId);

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

    expect(await issueGiftCardsForOrder(db, storeId, orderId)).toEqual([]);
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

    const issued = await issueGiftCardsForOrder(db, storeId, orderId);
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
      issueGiftCardsForOrder(db, storeId, orderId),
      issueGiftCardsForOrder(db, storeId, orderId),
    ]);

    const rows = await cardsForOrder(orderId);
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.sequence).sort()).toEqual([0, 1, 2]);

    // Both callers may observe the same raced row, but never different rows.
    const observed = new Set(
      [...first, ...second].map((card) => card.id)
    );
    expect(observed.size).toBe(3);
  });

  test("rejects an order that belongs to another store", async () => {
    const { orderId } = await seedOrderWithLine({ quantity: 1 });

    await expect(
      issueGiftCardsForOrder(db, "str_other", orderId)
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
      { amount: 5_000, idempotencyKey: "manual-gift-issue" }
    );

    expect(await cardsForOrder(orderId)).toHaveLength(2);

    // Replaying the manual capture must not issue another pair.
    await recordManualPaymentForStore(
      db,
      storeId,
      orderId,
      { amount: 5_000, idempotencyKey: "manual-gift-issue" }
    );
    expect(await cardsForOrder(orderId)).toHaveLength(2);
  });
});
