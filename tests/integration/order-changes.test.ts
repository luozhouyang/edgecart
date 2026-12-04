import { beforeEach, describe, expect, test } from "vitest";

import {
  cart,
  order,
  orderItem,
  orderLineItem,
  type CommerceDatabase,
} from "../../packages/commerce-core/src/index.ts";
import {
  cancelOrderChangeForStore,
  cancelReturnForStore,
  confirmOrderChangeForStore,
  createClaimForStore,
  createExchangeForStore,
  createReturnForStore,
  getClaimForStore,
  getExchangeForStore,
  getOrderChangeForStore,
  getReturnForStore,
  listOrderChangesForStore,
  listReturnsForStore,
} from "../../packages/commerce-order-changes/src/index.ts";
import {
  createClaimSchema,
  createExchangeSchema,
  createReturnSchema,
} from "../../packages/api-schemas/src/index.ts";
import { eq } from "drizzle-orm";
import { resetDatabase, seedPricedVariant } from "./helpers";

/**
 * Return/claim/exchange lifecycles on real D1: creation, order-change
 * confirmation, the requested-quantity rollup on `order_item`, cancellation,
 * and the guard that stops concurrent requests over-returning a line.
 */

const ORDER_ID = "ord_changes";
const LINE_ID = "item_line_changes";

let db: CommerceDatabase;
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;

  await db.insert(cart).values({
    id: "cart_changes",
    storeId,
    currencyCode: "usd",
  } as never);
  await db.insert(order).values({
    id: ORDER_ID,
    storeId,
    cartId: "cart_changes",
    displayId: 1,
    currencyCode: "usd",
    email: "buyer@example.com",
  } as never);
  await db.insert(orderLineItem).values({
    id: LINE_ID,
    storeId,
    orderId: ORDER_ID,
    title: "Test product",
    quantity: 2,
    unitPrice: 5_000,
    requiresShipping: false,
  } as never);
  await db.insert(orderItem).values({
    id: "oi_changes",
    storeId,
    orderId: ORDER_ID,
    itemId: LINE_ID,
    unitPrice: 5_000,
    quantity: 2,
  } as never);
});

async function latestOrderItem() {
  const rows = await db
    .select()
    .from(orderItem)
    .where(eq(orderItem.orderId, ORDER_ID));
  return rows.sort((left, right) => right.version - left.version)[0];
}

describe("returns", () => {
  test("creates, lists and reads a return with its order change", async () => {
    const created = await createReturnForStore(
      db,
      storeId,
      ORDER_ID,
      createReturnSchema.parse({
        items: [{ id: LINE_ID, quantity: 1, reason: "damaged" }],
      }),
      "user_1"
    );

    expect(created.status).toBe("requested");
    expect(created.items).toHaveLength(1);
    expect(created.items[0]).toMatchObject({
      item_id: LINE_ID,
      quantity: 1,
      received_quantity: 0,
      reason: "damaged",
    });

    const listed = await listReturnsForStore(db, storeId, ORDER_ID);
    expect(listed.map((row) => row.id)).toEqual([created.id]);

    const fetched = await getReturnForStore(db, storeId, created.id);
    expect(fetched.id).toBe(created.id);

    const changes = await listOrderChangesForStore(db, storeId, ORDER_ID);
    expect(changes[0]).toMatchObject({
      id: created.order_change_id,
      type: "return",
      status: "requested",
    });
  });

  test("confirms a return and records the requested quantity", async () => {
    const created = await createReturnForStore(
      db,
      storeId,
      ORDER_ID,
      createReturnSchema.parse({
        items: [{ id: LINE_ID, quantity: 1 }],
      })
    );

    const confirmed = await confirmOrderChangeForStore(
      db,
      storeId,
      created.order_change_id!,
      "admin_1"
    );
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.confirmed_by).toBe("admin_1");
    expect((await latestOrderItem()).returnRequestedQuantity).toBe(1);
  });

  test("canceling a confirmed return reverts the requested quantity", async () => {
    const created = await createReturnForStore(
      db,
      storeId,
      ORDER_ID,
      createReturnSchema.parse({
        items: [{ id: LINE_ID, quantity: 1 }],
      })
    );
    await confirmOrderChangeForStore(
      db,
      storeId,
      created.order_change_id!,
      "admin_1"
    );

    const canceled = await cancelReturnForStore(
      db,
      storeId,
      created.id,
      "admin_1"
    );
    expect(canceled.status).toBe("canceled");
    expect((await latestOrderItem()).returnRequestedQuantity).toBe(0);

    const change = await getOrderChangeForStore(
      db,
      storeId,
      created.order_change_id!
    );
    expect(change.status).toBe("canceled");
  });

  test("rejects over-returning a line item", async () => {
    await expect(
      createReturnForStore(
        db,
        storeId,
        ORDER_ID,
        createReturnSchema.parse({
          items: [{ id: LINE_ID, quantity: 3 }],
        })
      )
    ).rejects.toMatchObject({ type: "invalid_data" });

    await createReturnForStore(
      db,
      storeId,
      ORDER_ID,
      createReturnSchema.parse({
        items: [{ id: LINE_ID, quantity: 2 }],
      })
    );
    await expect(
      createReturnForStore(
        db,
        storeId,
        ORDER_ID,
        createReturnSchema.parse({
          items: [{ id: LINE_ID, quantity: 1 }],
        })
      )
    ).rejects.toMatchObject({ type: "invalid_data" });
  });
});

describe("claims", () => {
  test("creates and cancels a claim", async () => {
    const claim = await createClaimForStore(
      db,
      storeId,
      ORDER_ID,
      createClaimSchema.parse({
        items: [{ id: LINE_ID, quantity: 1 }],
        type: "refund",
      }),
      "user_1"
    );
    expect(claim.status).toBe("requested");
    expect(claim.type).toBe("refund");
    expect(claim.items).toHaveLength(1);

    const canceled = await cancelOrderChangeForStore(
      db,
      storeId,
      claim.order_change_id!,
      "admin_1"
    );
    expect(canceled.status).toBe("canceled");
    expect((await getClaimForStore(db, storeId, claim.id)).status).toBe(
      "canceled"
    );
  });
});

describe("exchanges", () => {
  test("creates and confirms an exchange with return items", async () => {
    const exchange = await createExchangeForStore(
      db,
      storeId,
      ORDER_ID,
      createExchangeSchema.parse({
        return_items: [{ id: LINE_ID, quantity: 1 }],
      }),
      "user_1"
    );
    expect(exchange.status).toBe("requested");
    expect(exchange.return_items).toHaveLength(1);
    expect(exchange.additional_items).toHaveLength(0);

    const fetched = await getExchangeForStore(db, storeId, exchange.id);
    expect(fetched.id).toBe(exchange.id);

    const confirmed = await confirmOrderChangeForStore(
      db,
      storeId,
      exchange.order_change_id!,
      "admin_1"
    );
    expect(confirmed.status).toBe("confirmed");
    expect((await latestOrderItem()).returnRequestedQuantity).toBe(1);
  });
});
