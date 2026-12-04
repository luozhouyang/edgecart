import { beforeEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";

import {
  cancelFulfillmentForStore,
  cart,
  createFulfillmentForStore,
  deliverFulfillmentForStore,
  listOrderFulfillmentsForStore,
  order,
  orderItem,
  orderLineItem,
  shipFulfillmentForStore,
} from "../../packages/commerce/src/index.ts";
import {
  createFulfillmentSchema,
  shipFulfillmentSchema,
} from "../../packages/api-schemas/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

/**
 * Fulfillment lifecycle on real D1: create -> ship -> deliver, plus the
 * guards that keep it from going backwards. The admin order page drives
 * exactly these calls, so the contract pinned here is the UI's.
 */

beforeEach(async () => {
  await resetDatabase();
});

async function seedOrder(quantity = 2) {
  const seeded = await seedPricedVariant();
  const { db, storeId } = seeded;

  const cartId = "cart_fulfill";
  await db.insert(cart).values({
    id: cartId,
    storeId,
    currencyCode: "usd",
  } as never);
  await db.insert(order).values({
    id: "ord_fulfill",
    storeId,
    cartId,
    displayId: 1,
    currencyCode: "usd",
    email: "buyer@example.com",
  } as never);

  const lineId = "item_line_1";
  await db.insert(orderLineItem).values({
    id: lineId,
    storeId,
    orderId: "ord_fulfill",
    title: "Test product",
    quantity,
    unitPrice: 5_000,
    requiresShipping: false,
  } as never);
  await db.insert(orderItem).values({
    id: "oi_1",
    storeId,
    orderId: "ord_fulfill",
    itemId: lineId,
    unitPrice: 5_000,
    quantity,
  } as never);

  return { ...seeded, cartId, lineId, orderId: "ord_fulfill" };
}

describe("fulfillment lifecycle", () => {
  test("create, ship, and deliver advance the order status", async () => {
    const { db, storeId, lineId, orderId } = await seedOrder(2);

    const created = await createFulfillmentForStore(
      db,
      storeId,
      orderId,
      createFulfillmentSchema.parse({
        items: [{ id: lineId, quantity: 2 }],
        // The seed line needs no shipping; declaring it keeps the fulfillment
        // from demanding a delivery address.
        requires_shipping: false,
      })
    );
    expect(created.items).toHaveLength(1);
    expect(created.items[0].quantity).toBe(2);
    expect(created.shipped_at).toBeNull();

    const [afterCreate] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(afterCreate.fulfillmentStatus).toBe("fulfilled");

    const shipped = await shipFulfillmentForStore(
      db,
      storeId,
      created.id,
      shipFulfillmentSchema.parse({
        tracking_numbers: ["TRACK-1"],
      })
    );
    expect(shipped.shipped_at).not.toBeNull();
    expect(shipped.labels.map((label) => label.tracking_number)).toEqual([
      "TRACK-1",
    ]);

    const [afterShip] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(afterShip.fulfillmentStatus).toBe("shipped");

    const delivered = await deliverFulfillmentForStore(
      db,
      storeId,
      created.id
    );
    expect(delivered.delivered_at).not.toBeNull();

    const [afterDeliver] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(afterDeliver.fulfillmentStatus).toBe("delivered");

    const list = await listOrderFulfillmentsForStore(db, storeId, orderId);
    expect(list.fulfillments).toHaveLength(1);
  });

  test("refuses to fulfill more than the order line has left", async () => {
    const { db, storeId, lineId, orderId } = await seedOrder(2);

    await expect(
      createFulfillmentForStore(
        db,
        storeId,
        orderId,
        createFulfillmentSchema.parse({
          items: [{ id: lineId, quantity: 3 }],
          requires_shipping: false,
        })
      )
    ).rejects.toMatchObject({ type: "invalid_data" });

    // A partial fulfillment succeeds and leaves the remainder open.
    const partial = await createFulfillmentForStore(
      db,
      storeId,
      orderId,
      createFulfillmentSchema.parse({
        items: [{ id: lineId, quantity: 1 }],
        requires_shipping: false,
      })
    );
    expect(partial.items[0].quantity).toBe(1);

    const [afterPartial] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(afterPartial.fulfillmentStatus).toBe("partially_fulfilled");

    const second = await createFulfillmentForStore(
      db,
      storeId,
      orderId,
      createFulfillmentSchema.parse({
        items: [{ id: lineId, quantity: 1 }],
        requires_shipping: false,
      })
    );
    expect(second.id).not.toBe(partial.id);

    // The line is now fully committed; another unit is rejected.
    await expect(
      createFulfillmentForStore(
        db,
        storeId,
        orderId,
        createFulfillmentSchema.parse({
          items: [{ id: lineId, quantity: 1 }],
          requires_shipping: false,
        })
      )
    ).rejects.toMatchObject({ type: "invalid_data" });
  });

  test("shipping requires a tracking number", () => {
    expect(() => shipFulfillmentSchema.parse({})).toThrow(
      "labels or tracking_numbers are required"
    );
  });

  test("delivery requires a shipment first", async () => {
    const { db, storeId, lineId, orderId } = await seedOrder(1);
    const created = await createFulfillmentForStore(
      db,
      storeId,
      orderId,
      createFulfillmentSchema.parse({
        items: [{ id: lineId, quantity: 1 }],
        requires_shipping: false,
      })
    );

    await expect(
      deliverFulfillmentForStore(db, storeId, created.id)
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("a shipped fulfillment cannot be shipped or canceled twice", async () => {
    const { db, storeId, lineId, orderId } = await seedOrder(1);
    const created = await createFulfillmentForStore(
      db,
      storeId,
      orderId,
      createFulfillmentSchema.parse({
        items: [{ id: lineId, quantity: 1 }],
        requires_shipping: false,
      })
    );
    await shipFulfillmentForStore(
      db,
      storeId,
      created.id,
      shipFulfillmentSchema.parse({
        tracking_numbers: ["TRACK-2"],
      })
    );

    await expect(
      shipFulfillmentForStore(
        db,
        storeId,
        created.id,
        shipFulfillmentSchema.parse({
          tracking_numbers: ["TRACK-3"],
        })
      )
    ).rejects.toMatchObject({ type: "conflict" });

    await expect(
      cancelFulfillmentForStore(db, storeId, created.id)
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("canceling an unshipped fulfillment releases its quantity", async () => {
    const { db, storeId, lineId, orderId } = await seedOrder(2);
    const created = await createFulfillmentForStore(
      db,
      storeId,
      orderId,
      createFulfillmentSchema.parse({
        items: [{ id: lineId, quantity: 2 }],
        requires_shipping: false,
      })
    );

    const canceled = await cancelFulfillmentForStore(db, storeId, created.id);
    expect(canceled.canceled_at).not.toBeNull();

    const [afterCancel] = await db
      .select()
      .from(order)
      .where(eq(order.id, orderId));
    expect(afterCancel.fulfillmentStatus).toBe("not_fulfilled");

    // The quantity is free again.
    const recreated = await createFulfillmentForStore(
      db,
      storeId,
      orderId,
      createFulfillmentSchema.parse({
        items: [{ id: lineId, quantity: 2 }],
        requires_shipping: false,
      })
    );
    expect(recreated.items[0].quantity).toBe(2);
  });

  test("a canceled or archived order cannot be fulfilled", async () => {
    const { db, storeId, lineId, orderId } = await seedOrder(1);

    await db
      .update(order)
      .set({ canceledAt: new Date(), status: "canceled" })
      .where(eq(order.id, orderId));
    await expect(
      createFulfillmentForStore(
        db,
        storeId,
        orderId,
        createFulfillmentSchema.parse({
          items: [{ id: lineId, quantity: 1 }],
          requires_shipping: false,
        })
      )
    ).rejects.toMatchObject({ type: "conflict" });

    await db
      .update(order)
      .set({ canceledAt: null, status: "archived" })
      .where(eq(order.id, orderId));
    await expect(
      createFulfillmentForStore(
        db,
        storeId,
        orderId,
        createFulfillmentSchema.parse({
          items: [{ id: lineId, quantity: 1 }],
          requires_shipping: false,
        })
      )
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("order line items from another order are rejected", async () => {
    const { db, storeId, orderId } = await seedOrder(1);

    await expect(
      createFulfillmentForStore(
        db,
        storeId,
        orderId,
        createFulfillmentSchema.parse({
          items: [{ id: "item_line_other", quantity: 1 }],
          requires_shipping: false,
        })
      )
    ).rejects.toMatchObject({ type: "not_found" });
  });
});
