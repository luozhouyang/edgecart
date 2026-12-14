import { beforeEach, expect, test } from "vitest";
import { eq } from "drizzle-orm";

import {
  cart,
  order,
  orderChange,
  orderChangeAction,
  orderSummary,
  toOrderChangeDTO,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import type { TotalsSnapshot } from "../../packages/contract/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

/**
 * Schema-level coverage for order edits: the working cart link on
 * `order_change`, the one-active-edit index, and the optional
 * `differenceDue` total written by a confirmed edit.
 */

const ORDER_ID = "ord_edit_schema";
const BASE_CART_ID = "cart_edit_schema_base";

let db: CommerceDatabase;
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;

  await db.insert(cart).values({
    id: BASE_CART_ID,
    storeId,
    currencyCode: "usd",
  } as never);
  await db.insert(order).values({
    id: ORDER_ID,
    storeId,
    cartId: BASE_CART_ID,
    displayId: 1,
    currencyCode: "usd",
  } as never);
});

test("stores the edit cart id on an order change", async () => {
  await db.insert(cart).values({
    id: "cart_edit_1",
    storeId,
    currencyCode: "usd",
  } as never);

  await db.insert(orderChange).values({
    id: "oc_1",
    storeId,
    orderId: ORDER_ID,
    cartId: "cart_edit_1",
    type: "edit",
    status: "requested",
    version: 1,
  } as never);

  const row = await db
    .select()
    .from(orderChange)
    .where(eq(orderChange.id, "oc_1"))
    .get();
  expect(row?.type).toBe("edit");
  expect(row?.cartId).toBe("cart_edit_1");
  expect(toOrderChangeDTO(row!).cartId).toBe("cart_edit_1");

  await db.insert(orderChangeAction).values({
    id: "oca_1",
    storeId,
    orderChangeId: "oc_1",
    orderId: ORDER_ID,
    action: "add_item",
    reference: "cart_line",
    referenceId: "line_1",
  } as never);

  const action = await db
    .select()
    .from(orderChangeAction)
    .where(eq(orderChangeAction.id, "oca_1"))
    .get();
  expect(action?.orderChangeId).toBe("oc_1");
});

test("allows one active edit per order but keeps history", async () => {
  const editCart = (id: string) => ({
    id,
    storeId,
    currencyCode: "usd",
  });

  await db.insert(cart).values(editCart("cart_edit_active") as never);

  await db.insert(orderChange).values({
    id: "oc_active",
    storeId,
    orderId: ORDER_ID,
    cartId: "cart_edit_active",
    type: "edit",
    status: "requested",
    version: 1,
  } as never);

  const conflict = await db
    .insert(orderChange)
    .values({
      id: "oc_conflict",
      storeId,
      orderId: ORDER_ID,
      type: "edit",
      status: "requested",
      version: 1,
    } as never)
    .catch((error: unknown) => error);
  const conflictMessage = [
    (conflict as Error | undefined)?.message,
    (conflict as { cause?: Error } | undefined)?.cause?.message,
  ].join(" ");
  expect(conflictMessage).toMatch(/UNIQUE constraint failed/);

  // A requested return is a different change type and is not limited by the
  // active-edit index.
  await db.insert(orderChange).values({
    id: "oc_return",
    storeId,
    orderId: ORDER_ID,
    type: "return",
    status: "requested",
    version: 1,
  } as never);

  await db
    .update(orderChange)
    .set({ status: "confirmed", confirmedAt: new Date() })
    .where(eq(orderChange.id, "oc_active"));

  // Once the previous edit is confirmed, a new edit can be staged.
  await db.insert(orderChange).values({
    id: "oc_next",
    storeId,
    orderId: ORDER_ID,
    type: "edit",
    status: "requested",
    version: 2,
  } as never);

  const rows = await db
    .select()
    .from(orderChange)
    .where(eq(orderChange.orderId, ORDER_ID));
  expect(rows.map((row) => row.id).sort()).toEqual([
    "oc_active",
    "oc_next",
    "oc_return",
  ]);
});

test("nulls the edit cart reference when the cart is deleted", async () => {
  await db.insert(cart).values({
    id: "cart_edit_delete",
    storeId,
    currencyCode: "usd",
  } as never);
  await db.insert(orderChange).values({
    id: "oc_delete",
    storeId,
    orderId: ORDER_ID,
    cartId: "cart_edit_delete",
    type: "edit",
    status: "requested",
    version: 1,
  } as never);

  await db.delete(cart).where(eq(cart.id, "cart_edit_delete"));

  const row = await db
    .select()
    .from(orderChange)
    .where(eq(orderChange.id, "oc_delete"))
    .get();
  expect(row?.cartId).toBeNull();
});

test("canceled and declined edits free the active-edit slot", async () => {
  const stage = async (id: string, cartId: string, version: number) => {
    await db.insert(cart).values({
      id: cartId,
      storeId,
      currencyCode: "usd",
    } as never);
    await db.insert(orderChange).values({
      id,
      storeId,
      orderId: ORDER_ID,
      cartId,
      type: "edit",
      status: "requested",
      version,
    } as never);
  };

  await stage("oc_canceled", "cart_edit_canceled", 1);
  await db
    .update(orderChange)
    .set({ status: "canceled", canceledAt: new Date() })
    .where(eq(orderChange.id, "oc_canceled"));

  await stage("oc_declined", "cart_edit_declined", 2);
  await db
    .update(orderChange)
    .set({ status: "declined", declinedAt: new Date() })
    .where(eq(orderChange.id, "oc_declined"));

  await stage("oc_reopened", "cart_edit_reopened", 3);

  const rows = await db
    .select()
    .from(orderChange)
    .where(eq(orderChange.orderId, ORDER_ID));
  expect(rows.map((row) => row.id).sort()).toEqual([
    "oc_canceled",
    "oc_declined",
    "oc_reopened",
  ]);
});

test("persists differenceDue in an order summary snapshot", async () => {
  const totals: TotalsSnapshot = {
    itemTotal: 5_000,
    itemSubtotal: 5_000,
    itemTaxTotal: 0,
    originalItemTotal: 5_000,
    originalItemSubtotal: 5_000,
    originalItemTaxTotal: 0,
    shippingTotal: 500,
    shippingSubtotal: 500,
    shippingTaxTotal: 0,
    originalShippingTotal: 500,
    originalShippingSubtotal: 500,
    originalShippingTaxTotal: 0,
    discountTotal: 0,
    discountTaxTotal: 0,
    giftCardTotal: 0,
    giftCardTaxTotal: 0,
    total: 5_500,
    subtotal: 5_500,
    taxTotal: 0,
    differenceDue: 1_500,
  };

  await db.insert(orderSummary).values({
    id: "osm_edit",
    storeId,
    orderId: ORDER_ID,
    version: 1,
    totals,
  } as never);

  const row = await db
    .select()
    .from(orderSummary)
    .where(eq(orderSummary.id, "osm_edit"))
    .get();
  expect(row?.totals.differenceDue).toBe(1_500);
});
