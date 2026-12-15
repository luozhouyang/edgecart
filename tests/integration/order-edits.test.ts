import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";
import { and, eq, isNull } from "drizzle-orm";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  addDraftShippingMethodForStore,
  addLineItemToCart,
  addOrderEditActionForStore,
  applyDraftPromotionForStore,
  campaign,
  cancelOrderEditForStore,
  confirmOrderEditForStore,
  convertDraftOrderForStore,
  createDraftOrderForStore,
  createOrderEditForStore,
  createPaymentSessionForStore,
  createPromotionForStore,
  cartAddress,
  fulfillment,
  getCartForStore,
  getOrderById,
  getOrderEditForStore,
  inventoryItem,
  inventoryLevel,
  order as orderTable,
  orderAddress,
  orderChange,
  orderItem,
  orderLineItemAdjustment,
  orderSummary,
  outboxEvent,
  paymentCollection,
  paymentSession,
  price,
  priceSet,
  productVariant,
  productVariantInventoryItem,
  productVariantPriceSet,
  promotion,
  recordManualPaymentForStore,
  refundPaymentForStore,
  reservationItem,
  stockLocation,
  store,
  taxRate,
  taxRegion,
  updateDraftOrderForStore,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { createPromotionSchema } from "../../packages/api-schemas/src/index.ts";
import type { OrderChangeDTO, OrderDTO } from "@edgecart/contract";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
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

interface SeedOrderOptions {
  quantity?: number;
  withAddress?: boolean;
  withBillingAddress?: boolean;
  withTax?: boolean;
  manageInventory?: boolean;
  stockedQuantity?: number;
}

async function seedTax(): Promise<void> {
  await db.insert(taxRegion).values({
    id: "txreg_test",
    storeId,
    countryCode: "us",
  });
  await db.insert(taxRate).values({
    id: "txrate_test",
    storeId,
    taxRegionId: "txreg_test",
    rate: 10,
    code: "TAX",
    name: "Tax",
    isDefault: true,
  });
}

async function enableInventory(stockedQuantity = 10): Promise<void> {
  await db
    .update(productVariant)
    .set({ manageInventory: true, allowBackorder: false })
    .where(eq(productVariant.id, variantId));
  await db.insert(inventoryItem).values({
    id: "iitem_test",
    storeId,
    sku: "SKU-TEST",
  });
  await db.insert(stockLocation).values({
    id: "sloc_test",
    storeId,
    name: "Main",
  });
  await db.insert(productVariantInventoryItem).values({
    variantId,
    inventoryItemId: "iitem_test",
    requiredQuantity: 1,
  });
  await db.insert(inventoryLevel).values({
    id: "ilev_test",
    storeId,
    inventoryItemId: "iitem_test",
    locationId: "sloc_test",
    stockedQuantity,
  });
}

async function seedSecondVariant(): Promise<string> {
  const secondVariantId = "var_second";
  await db.batch([
    db.insert(productVariant).values({
      id: secondVariantId,
      storeId,
      productId: "prod_test",
      title: "Second",
    }),
    db.insert(priceSet).values({ id: "pset_second", storeId }),
    db.insert(productVariantPriceSet).values({
      variantId: secondVariantId,
      priceSetId: "pset_second",
    }),
    db.insert(price).values({
      id: "price_second",
      storeId,
      priceSetId: "pset_second",
      currencyCode: "usd",
      amount: 2_000,
    }),
  ] as never);
  return secondVariantId;
}

async function enableSecondVariantInventory(
  secondVariantId: string,
  stockedQuantity = 10
): Promise<void> {
  await db
    .update(productVariant)
    .set({ manageInventory: true, allowBackorder: false })
    .where(eq(productVariant.id, secondVariantId));
  await db.insert(inventoryItem).values({
    id: "iitem_second",
    storeId,
    sku: "SKU-SECOND",
  });
  await db.insert(productVariantInventoryItem).values({
    variantId: secondVariantId,
    inventoryItemId: "iitem_second",
    requiredQuantity: 1,
  });
  await db.insert(inventoryLevel).values({
    id: "ilev_second",
    storeId,
    inventoryItemId: "iitem_second",
    locationId: "sloc_test",
    stockedQuantity,
  });
}

async function seedOrder(options: SeedOrderOptions = {}): Promise<OrderDTO> {
  if (options.manageInventory) {
    await enableInventory(options.stockedQuantity ?? 10);
  }
  if (options.withTax) {
    await seedTax();
  }

  const draft = await createDraftOrderForStore(db, storeId, {
    regionId,
    currencyCode: "usd",
    email: "buyer@example.com",
  });
  await addLineItemToCart(db, storeId, draft.order.cartId, {
    variantId,
    quantity: options.quantity ?? 1,
  });
  // Draft conversion now requires a shipping address for shippable lines.
  await updateDraftOrderForStore(db, storeId, draft.order.id, {
    shippingAddress: options.withAddress
      ? {
          firstName: "Original",
          address1: "1 Original St",
          city: "Test",
          countryCode: "us",
        }
      : {
          firstName: "Buyer",
          address1: "10 Test Ave",
          city: "Test",
          countryCode: "us",
        },
    ...(options.withBillingAddress
      ? {
          billingAddress: {
            firstName: "Billing",
            address1: "9 Billing Rd",
            city: "Test",
            countryCode: "us",
          },
        }
      : {}),
  });
  await addDraftShippingMethodForStore(db, storeId, draft.order.id, {
    name: "Standard",
    amount: 0,
    isTaxInclusive: false,
  });

  return await convertDraftOrderForStore(db, storeId, draft.order.id, {
    payment: "pending",
  });
}

async function reservedTotal(lineItemId: string): Promise<number> {
  const rows = await db
    .select()
    .from(reservationItem)
    .where(
      and(
        eq(reservationItem.storeId, storeId),
        eq(reservationItem.lineItemId, lineItemId),
        isNull(reservationItem.deletedAt)
      )
    );
  return rows.reduce((sum, row) => sum + row.quantity, 0);
}

async function inventoryReserved(levelId = "ilev_test"): Promise<number> {
  const [row] = await db
    .select()
    .from(inventoryLevel)
    .where(eq(inventoryLevel.id, levelId));
  return row?.reservedQuantity ?? 0;
}

describe("order edit creation and cancellation", () => {
  test("seeds an edit cart from the current order version", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);

    expect(edit.change.type).toBe("edit");
    expect(edit.change.status).toBe("requested");
    expect(edit.change.version).toBe(1);
    expect(edit.change.cartId).toBe(edit.cart.id);
    expect(edit.cart.metadata.orderEdit).toBe(true);
    expect(edit.cart.items).toHaveLength(1);
    expect(edit.cart.items[0].quantity).toBe(1);
    expect(edit.cart.items[0].metadata.orderLineItemId).toBe(
      order.items[0].id
    );
    expect(edit.cart.shippingMethods).toHaveLength(1);
    expect(edit.cart.shippingMethods[0].amount).toBe(0);
    expect(edit.cart.total).toBe(order.total);
    expect(edit.actions).toHaveLength(0);
  });

  test("quantity-only confirm preserves addresses, tax and totals", async () => {
    const order = await seedOrder({
      withAddress: true,
      withTax: true,
    });
    expect(order.shippingAddress?.address1).toBe("1 Original St");
    expect(order.taxTotal).toBe(400);
    expect(order.total).toBe(4_400);

    const edit = await createOrderEditForStore(db, storeId, order.id);
    expect(edit.cart.shippingAddress?.address1).toBe("1 Original St");
    expect(edit.cart.taxTotal).toBe(400);
    const editShippingAddressId = edit.cart.shippingAddressId;

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );

    expect(after.version).toBe(2);
    expect(after.shippingAddressId).toBe(order.shippingAddressId);
    expect(after.shippingAddress?.address1).toBe("1 Original St");
    expect(after.taxTotal).toBe(400);
    expect(after.total).toBe(4_400);
    expect(after.summary?.totals.taxTotal).toBe(400);
    expect(after.summary?.totals.differenceDue).toBe(4_400);
    expect(after.items[0].taxLines).toHaveLength(1);

    const addresses = await db
      .select()
      .from(cartAddress)
      .where(eq(cartAddress.id, editShippingAddressId!));
    expect(addresses).toHaveLength(0);
  });

  test("allows only one active edit and frees the slot when canceled", async () => {
    const order = await seedOrder();
    const first = await createOrderEditForStore(db, storeId, order.id);

    await expect(
      createOrderEditForStore(db, storeId, order.id)
    ).rejects.toMatchObject({ type: "conflict" });

    await cancelOrderEditForStore(db, storeId, first.change.id);

    const second = await createOrderEditForStore(db, storeId, order.id);
    expect(second.change.id).not.toBe(first.change.id);
    expect(second.change.status).toBe("requested");
  });

  test("cancels an edit without touching the order", async () => {
    const order = await seedOrder({ withAddress: true });
    const edit = await createOrderEditForStore(db, storeId, order.id);
    expect(edit.cart.shippingAddress?.address1).toBe("1 Original St");
    const editShippingAddressId = edit.cart.shippingAddressId;

    const canceled = await cancelOrderEditForStore(
      db,
      storeId,
      edit.change.id
    );
    expect(canceled.status).toBe("canceled");
    expect(canceled.cartId).toBeNull();

    await expect(
      getOrderEditForStore(db, storeId, order.id)
    ).rejects.toMatchObject({ type: "not_found" });
    await expect(
      getCartForStore(db, storeId, edit.cart.id)
    ).rejects.toMatchObject({ type: "not_found" });

    const unchanged = await getOrderById(db, storeId, order.id);
    expect(unchanged.version).toBe(1);
    expect(unchanged.total).toBe(order.total);

    // Canceling again is idempotent instead of deleting unrelated state.
    const again = await cancelOrderEditForStore(
      db,
      storeId,
      edit.change.id
    );
    expect(again.status).toBe("canceled");

    const cartAddresses = await db
      .select()
      .from(cartAddress)
      .where(eq(cartAddress.id, editShippingAddressId!));
    expect(cartAddresses).toHaveLength(0);

    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "order.edit_canceled"),
          eq(outboxEvent.aggregateId, edit.change.id)
        )
      );
    expect(events).toHaveLength(1);
  });

  test("rejects drafts, canceled and archived orders", async () => {
    const draft = await createDraftOrderForStore(db, storeId, {
      regionId,
      currencyCode: "usd",
      email: "buyer@example.com",
    });
    await expect(
      createOrderEditForStore(db, storeId, draft.order.id)
    ).rejects.toMatchObject({ type: "conflict" });

    const order = await seedOrder();
    await db
      .update(orderTable)
      .set({ status: "canceled" })
      .where(eq(orderTable.id, order.id));
    await expect(
      createOrderEditForStore(db, storeId, order.id)
    ).rejects.toMatchObject({ type: "conflict" });

    const archived = await seedOrder();
    await db
      .update(orderTable)
      .set({ status: "archived" })
      .where(eq(orderTable.id, archived.id));
    await expect(
      createOrderEditForStore(db, storeId, archived.id)
    ).rejects.toMatchObject({ type: "conflict" });
  });
});

describe("order edit actions", () => {
  test("stages item, shipping, address and email changes", async () => {
    const order = await seedOrder();
    const secondVariantId = await seedSecondVariant();
    const edit = await createOrderEditForStore(db, storeId, order.id);
    const originalLineId = edit.cart.items[0].id;

    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "add_item",
      variantId: secondVariantId,
      quantity: 2,
    });
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: originalLineId,
      quantity: 3,
    });
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_shipping_method",
      name: "Express",
      amount: 1_500,
    });
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_shipping_address",
      address: {
        firstName: "Ada",
        address1: "1 Main St",
        city: "Test",
        countryCode: "us",
      },
    });
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_billing_address",
      address: {
        firstName: "Ada",
        address1: "2 Billing Rd",
        city: "Test",
        countryCode: "us",
      },
    });
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_email",
      email: "Buyer2@Example.com",
    });

    const read = await getOrderEditForStore(db, storeId, order.id);
    expect(read.cart.items).toHaveLength(2);
    expect(
      read.cart.items.find((item) => item.id === originalLineId)?.quantity
    ).toBe(3);
    expect(read.cart.shippingMethods).toHaveLength(1);
    expect(read.cart.shippingMethods[0].name).toBe("Express");
    expect(read.cart.shippingMethods[0].amount).toBe(1_500);
    expect(
      read.cart.shippingMethods[0].metadata.orderShippingMethodId
    ).toBe(order.shippingMethods[0].id);
    expect(read.cart.shippingAddress?.address1).toBe("1 Main St");
    expect(read.cart.billingAddress?.address1).toBe("2 Billing Rd");
    expect(read.cart.email).toBe("buyer2@example.com");
    expect(read.actions).toHaveLength(6);
    expect(read.change.actions).toHaveLength(6);

    // Shipping removal is only allowed once no shippable lines remain.
    for (const item of read.cart.items) {
      await addOrderEditActionForStore(db, storeId, edit.change.id, {
        action: "remove_item",
        itemId: item.id,
      });
    }
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "remove_shipping_method",
    });
    const withoutShipping = await getOrderEditForStore(
      db,
      storeId,
      order.id
    );
    expect(withoutShipping.cart.items).toHaveLength(0);
    expect(withoutShipping.cart.shippingMethods).toHaveLength(0);
  });

  test("a rejected shipping replacement keeps the staged method", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);

    await expect(
      addOrderEditActionForStore(db, storeId, edit.change.id, {
        action: "set_shipping_method",
      })
    ).rejects.toMatchObject({ type: "invalid_data" });

    const read = await getOrderEditForStore(db, storeId, order.id);
    expect(read.cart.shippingMethods).toHaveLength(1);
    expect(read.cart.shippingMethods[0].name).toBe("Standard");
  });

  test("rejects lines that belong to another cart", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);

    await expect(
      addOrderEditActionForStore(db, storeId, edit.change.id, {
        action: "set_quantity",
        itemId: "cali_not_in_this_cart",
        quantity: 2,
      })
    ).rejects.toMatchObject({ type: "not_found" });
  });

  test("rejects actions once the edit is no longer requested", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);
    await cancelOrderEditForStore(db, storeId, edit.change.id);

    await expect(
      addOrderEditActionForStore(db, storeId, edit.change.id, {
        action: "add_item",
        variantId,
        quantity: 1,
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });
});

describe("order edit snapshots", () => {
  test("retains the order unit price after the live variant price changes", async () => {
    const order = await seedOrder();
    await db
      .update(price)
      .set({ amount: 6_000 })
      .where(eq(price.storeId, storeId));

    const edit = await createOrderEditForStore(db, storeId, order.id);
    expect(edit.cart.items[0].unitPrice).toBe(4_000);
    expect(edit.cart.items[0].isCustomPrice).toBe(true);

    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    });
    const staged = await getOrderEditForStore(db, storeId, order.id);
    expect(staged.cart.items[0].unitPrice).toBe(4_000);

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(after.items[0].unitPrice).toBe(4_000);
    expect(after.itemTotal).toBe(8_000);
    expect(after.summary?.totals.total).toBe(8_000);
  });

  test("a limit-1 checkout promotion survives a quantity-only edit", async () => {
    const created = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "LIMIT1",
        status: "active",
        limit: 1,
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );

    const draft = await createDraftOrderForStore(db, storeId, {
      regionId,
      currencyCode: "usd",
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
    await applyDraftPromotionForStore(db, storeId, draft.order.id, {
      code: "LIMIT1",
    });
    const order = await convertDraftOrderForStore(
      db,
      storeId,
      draft.order.id,
      { payment: "pending" }
    );
    expect(order.discountTotal).toBe(400);

    let [promotionRow] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, created.id));
    expect(promotionRow.used).toBe(1);

    const edit = await createOrderEditForStore(db, storeId, order.id);
    expect(edit.cart.discountTotal).toBe(400);
    expect(edit.cart.promotions.map((entry) => entry.id)).toContain(
      created.id
    );

    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    });
    const staged = await getOrderEditForStore(db, storeId, order.id);
    expect(staged.cart.discountTotal).toBe(800);

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(after.discountTotal).toBe(800);
    expect(after.summary?.totals.total).toBe(7_200);

    [promotionRow] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, created.id));
    expect(promotionRow.used).toBe(1);
  });

  test("a manual line adjustment survives an unrelated edit", async () => {
    const order = await seedOrder();
    await db.insert(orderLineItemAdjustment).values({
      id: "ordlia_manual",
      storeId,
      orderId: order.id,
      itemId: order.items[0].id,
      code: "MANUAL",
      amount: 500,
      isTaxInclusive: false,
      description: "Manual adjustment",
      providerId: "manual",
    });

    const edit = await createOrderEditForStore(db, storeId, order.id);
    expect(edit.cart.discountTotal).toBe(500);
    expect(
      edit.cart.items[0].adjustments.find(
        (adjustment) => adjustment.providerId === "manual"
      )?.amount
    ).toBe(500);

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(after.discountTotal).toBe(500);
    expect(after.total).toBe(3_500);
    expect(
      after.items[0].adjustments.find(
        (adjustment) => adjustment.providerId === "manual"
      )?.amount
    ).toBe(500);
  });
});

describe("order edit confirmation", () => {
  test("writes a new order version and computes the difference due", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    });

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );

    expect(after.version).toBe(2);
    expect(after.items).toHaveLength(1);
    expect(after.items[0].quantity).toBe(2);
    expect(after.items[0].unitPrice).toBe(4_000);
    expect(after.summary?.version).toBe(2);
    expect(after.summary?.totals.total).toBe(8_000);
    expect(after.summary?.totals.differenceDue).toBe(8_000);
    expect(after.itemTotal).toBe(8_000);

    const [change] = await db
      .select()
      .from(orderChange)
      .where(eq(orderChange.id, edit.change.id));
    expect(change.status).toBe("confirmed");
    expect(change.version).toBe(2);
    expect(change.cartId).toBeNull();

    // Collection growth is part of the confirm batch, not a follow-up call.
    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    expect(collection.amount).toBe(8_000);

    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "order.edited"),
          eq(outboxEvent.aggregateId, order.id)
        )
      );
    expect(events).toHaveLength(1);
    expect(events[0].payload.version).toBe(2);
    expect(events[0].payload.old_totals).toMatchObject({ total: 4_000 });
    expect(events[0].payload.new_totals).toMatchObject({ total: 8_000 });
    expect(events[0].payload.difference_due).toBe(8_000);
    expect(events[0].payload.actions).toEqual([
      expect.objectContaining({
        action: "set_quantity",
        amount: null,
      }),
    ]);
  });

  test("grows the collection atomically with the new version", async () => {
    const order = await seedOrder();
    await db
      .update(paymentCollection)
      .set({
        authorizedAmount: 4_000,
        capturedAmount: 4_000,
        status: "completed",
      })
      .where(eq(paymentCollection.orderId, order.id));

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    });

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(after.version).toBe(2);
    expect(after.paymentStatus).toBe("partially_captured");

    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    expect(collection.amount).toBe(8_000);
    expect(collection.status).toBe("partially_captured");
  });

  test("cancels an active payment session sized for the pre-edit amount", async () => {
    const order = await seedOrder();
    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    expect(collection.amount).toBe(4_000);
    await db.insert(paymentSession).values({
      id: "payses_pre_edit",
      storeId,
      paymentCollectionId: collection.id,
      currencyCode: "usd",
      amount: 4_000,
      providerId: "manual",
      status: "pending",
    });

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    });
    await confirmOrderEditForStore(db, storeId, edit.change.id, {
      expectedVersion: order.version,
    });

    const [stale] = await db
      .select()
      .from(paymentSession)
      .where(eq(paymentSession.id, "payses_pre_edit"));
    expect(stale.status).toBe("canceled");

    // The active-session unique index no longer pins the collection to the
    // pre-edit amount: a replacement sized for the new total can be created.
    const refreshed = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      { providerId: "manual" }
    );
    const active = refreshed.sessions.filter((session) =>
      ["pending", "requires_more", "pending_authorization"].includes(
        session.status
      )
    );
    expect(active).toHaveLength(1);
    expect(active[0]?.amount).toBe(8_000);
  });

  test("grows gross of a refund and sizes the replacement session to the net outstanding", async () => {
    const order = await seedOrder();
    const paid = await recordManualPaymentForStore(db, storeId, order.id, {
      amount: 4_000,
    });
    await refundPaymentForStore(db, storeId, paid.payment.id, {
      amount: 1_000,
    });

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    });
    await confirmOrderEditForStore(db, storeId, edit.change.id, {
      expectedVersion: order.version,
    });

    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    // 8 000 new total + 1 000 refunded, not the old 8 000 gross target.
    expect(collection.amount).toBe(9_000);
    expect(collection.capturedAmount).toBe(4_000);
    expect(collection.refundedAmount).toBe(1_000);

    const refreshed = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      { providerId: "manual" }
    );
    const active = refreshed.sessions.filter((session) =>
      ["pending", "requires_more", "pending_authorization"].includes(
        session.status
      )
    );
    // Net outstanding: 8 000 - (4 000 - 1 000) = 5 000.
    expect(active).toHaveLength(1);
    expect(active[0]?.amount).toBe(5_000);
  });

  test("sizes growth to the net outstanding after a refund is re-collected", async () => {
    const order = await seedOrder();
    const paid = await recordManualPaymentForStore(db, storeId, order.id, {
      amount: 4_000,
    });
    await refundPaymentForStore(db, storeId, paid.payment.id, {
      amount: 1_000,
    });
    await recordManualPaymentForStore(db, storeId, order.id, {
      amount: 1_000,
    });

    const recollected = await getOrderById(db, storeId, order.id);
    expect(recollected.paymentStatus).toBe("captured");

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    });
    await confirmOrderEditForStore(db, storeId, edit.change.id, {
      expectedVersion: order.version,
    });

    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    expect(collection.amount).toBe(9_000);
    expect(collection.capturedAmount).toBe(5_000);
    expect(collection.refundedAmount).toBe(1_000);

    const refreshed = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      { providerId: "manual" }
    );
    const active = refreshed.sessions.filter((session) =>
      ["pending", "requires_more", "pending_authorization"].includes(
        session.status
      )
    );
    // Net outstanding: 8 000 - (5 000 - 1 000) = 4 000.
    expect(active).toHaveLength(1);
    expect(active[0]?.amount).toBe(4_000);
  });

  test("keeps captured status after a re-collected refund across no-op and shrink edits", async () => {
    const order = await seedOrder({ quantity: 2 });
    expect(order.total).toBe(8_000);
    const paid = await recordManualPaymentForStore(db, storeId, order.id, {
      amount: 8_000,
    });
    await refundPaymentForStore(db, storeId, paid.payment.id, {
      amount: 2_000,
    });
    await recordManualPaymentForStore(db, storeId, order.id, {
      amount: 2_000,
    });
    expect((await getOrderById(db, storeId, order.id)).paymentStatus).toBe(
      "captured"
    );

    // A no-op edit must not derive its status from the refund history.
    const noop = await createOrderEditForStore(db, storeId, order.id);
    const afterNoop = await confirmOrderEditForStore(
      db,
      storeId,
      noop.change.id,
      { expectedVersion: order.version }
    );
    expect(afterNoop.version).toBe(2);
    expect(afterNoop.paymentStatus).toBe("captured");

    // Shrinking below the net collected amount also stays captured.
    const shrink = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, shrink.change.id, {
      action: "set_quantity",
      itemId: shrink.cart.items[0].id,
      quantity: 1,
    });
    const afterShrink = await confirmOrderEditForStore(
      db,
      storeId,
      shrink.change.id,
      { expectedVersion: afterNoop.version }
    );
    expect(afterShrink.total).toBe(4_000);
    expect(afterShrink.paymentStatus).toBe("captured");

    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    expect(collection.capturedAmount).toBe(10_000);
    expect(collection.refundedAmount).toBe(2_000);
  });

  test("sizes growth to the full net outstanding after a full refund", async () => {
    const order = await seedOrder();
    const paid = await recordManualPaymentForStore(db, storeId, order.id, {
      amount: 4_000,
    });
    await refundPaymentForStore(db, storeId, paid.payment.id, {
      amount: 4_000,
    });

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    });
    await confirmOrderEditForStore(db, storeId, edit.change.id, {
      expectedVersion: order.version,
    });

    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    expect(collection.amount).toBe(12_000);
    expect(collection.capturedAmount).toBe(4_000);
    expect(collection.refundedAmount).toBe(4_000);

    const refreshed = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      { providerId: "manual" }
    );
    const active = refreshed.sessions.filter((session) =>
      ["pending", "requires_more", "pending_authorization"].includes(
        session.status
      )
    );
    // Net outstanding: 8 000 - (4 000 - 4 000) = 8 000.
    expect(active).toHaveLength(1);
    expect(active[0]?.amount).toBe(8_000);
  });

  test("keeps sessions already sized for the new remaining and other collections", async () => {
    const order = await seedOrder();
    const otherOrder = await seedOrder();
    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    const [otherCollection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, otherOrder.id));

    await db.insert(paymentSession).values([
      {
        id: "payses_stale_growth",
        storeId,
        paymentCollectionId: collection.id,
        currencyCode: "usd",
        amount: 4_000,
        providerId: "manual",
        status: "pending",
      },
      {
        // Already sized for the new remaining amount (8 000) after growth.
        id: "payses_already_sized",
        storeId,
        paymentCollectionId: collection.id,
        currencyCode: "usd",
        amount: 8_000,
        providerId: "stripe",
        status: "pending_authorization",
        data: { client_secret: "cs_test_sized" },
      },
      {
        id: "payses_other_collection",
        storeId,
        paymentCollectionId: otherCollection.id,
        currencyCode: "usd",
        amount: 4_000,
        providerId: "manual",
        status: "pending",
      },
    ]);

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    });
    await confirmOrderEditForStore(db, storeId, edit.change.id, {
      expectedVersion: order.version,
    });

    const sessions = await db.select().from(paymentSession);
    const byId = new Map(sessions.map((session) => [session.id, session]));
    expect(byId.get("payses_stale_growth")?.status).toBe("canceled");
    expect(byId.get("payses_already_sized")?.status).toBe(
      "pending_authorization"
    );
    expect(byId.get("payses_other_collection")?.status).toBe("pending");
  });

  test("cancels an oversized session when the edit shrinks the order", async () => {
    const order = await seedOrder({ quantity: 2 });
    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    expect(collection.amount).toBe(8_000);
    await db.insert(paymentSession).values({
      id: "payses_shrink",
      storeId,
      paymentCollectionId: collection.id,
      currencyCode: "usd",
      amount: 8_000,
      providerId: "manual",
      status: "pending",
    });

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 1,
    });
    await confirmOrderEditForStore(db, storeId, edit.change.id, {
      expectedVersion: order.version,
    });

    const [shrunk] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    expect(shrunk.amount).toBe(4_000);

    const [session] = await db
      .select()
      .from(paymentSession)
      .where(eq(paymentSession.id, "payses_shrink"));
    expect(session.status).toBe("canceled");

    const refreshed = await createPaymentSessionForStore(
      db,
      storeId,
      collection.id,
      { providerId: "manual" }
    );
    const active = refreshed.sessions.filter((candidate) =>
      ["pending", "requires_more", "pending_authorization"].includes(
        candidate.status
      )
    );
    expect(active).toHaveLength(1);
    expect(active[0]?.amount).toBe(4_000);
  });

  test("snapshots changed addresses and email into the new order", async () => {
    const order = await seedOrder({ withAddress: true });
    const originalAddressId = order.shippingAddressId;
    expect(order.shippingAddress?.address1).toBe("1 Original St");

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_shipping_address",
      address: {
        firstName: "New",
        address1: "2 New Rd",
        city: "Test",
        countryCode: "us",
      },
    });
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_email",
      email: "new-buyer@example.com",
    });

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );

    expect(after.email).toBe("new-buyer@example.com");
    expect(after.shippingAddress?.address1).toBe("2 New Rd");
    expect(after.shippingAddressId).not.toBe(originalAddressId);

    const addresses = await db
      .select()
      .from(orderAddress)
      .where(eq(orderAddress.storeId, storeId));
    expect(addresses).toHaveLength(2);
    expect(addresses.map((row) => row.id)).toContain(originalAddressId);
  });

  test("changing only shipping keeps the billing address", async () => {
    const order = await seedOrder({
      withAddress: true,
      withBillingAddress: true,
      withTax: true,
    });
    const originalBillingId = order.billingAddressId;
    expect(order.billingAddress?.address1).toBe("9 Billing Rd");

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_shipping_address",
      address: {
        firstName: "New",
        address1: "2 New Rd",
        city: "Test",
        countryCode: "us",
      },
    });

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );

    expect(after.shippingAddress?.address1).toBe("2 New Rd");
    expect(after.shippingAddressId).not.toBe(order.shippingAddressId);
    expect(after.billingAddressId).toBe(originalBillingId);
    expect(after.billingAddress?.address1).toBe("9 Billing Rd");
    expect(after.taxTotal).toBe(400);
  });

  test("rejects an edit below the fulfilled quantity", async () => {
    const order = await seedOrder();
    await db
      .update(orderItem)
      .set({ fulfilledQuantity: 1 })
      .where(
        and(
          eq(orderItem.storeId, storeId),
          eq(orderItem.orderId, order.id),
          eq(orderItem.version, order.version)
        )
      );

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "remove_item",
      itemId: edit.cart.items[0].id,
    });

    await expect(
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: order.version,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const unchanged = await getOrderById(db, storeId, order.id);
    expect(unchanged.version).toBe(1);
    expect(unchanged.items[0].quantity).toBe(1);
  });

  test("rejects a stale expected version", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);

    await expect(
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: order.version + 1,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const still = await getOrderEditForStore(db, storeId, order.id);
    expect(still.change.status).toBe("requested");
    const current = await getOrderById(db, storeId, order.id);
    expect(current.version).toBe(1);
  });

  test("replays a confirm response for the same idempotency key", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);

    const first = await confirmOrderEditForStore(db, storeId, edit.change.id, {
      expectedVersion: order.version,
      idempotencyKey: "confirm-replay",
    });
    const replay = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      {
        expectedVersion: order.version,
        idempotencyKey: "confirm-replay",
      }
    );

    expect(replay.id).toBe(first.id);
    expect(replay.version).toBe(2);
    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "order.edited")
        )
      );
    expect(events).toHaveLength(1);

    await expect(
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: order.version,
        idempotencyKey: "confirm-other",
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("conflicting a second time rejects instead of writing version 3", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);

    const first = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(first.version).toBe(2);

    await expect(
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: order.version,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const current = await getOrderById(db, storeId, order.id);
    expect(current.version).toBe(2);
  });

  test("concurrent confirms produce one version", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);
    const results = await Promise.allSettled([
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: order.version,
      }),
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: order.version,
      }),
    ]);

    const fulfilled = results.filter(
      (result) => result.status === "fulfilled"
    );
    const rejected = results.filter(
      (result) => result.status === "rejected"
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(
      (rejected[0] as PromiseRejectedResult).reason
    ).toMatchObject({ type: "conflict" });

    const current = await getOrderById(db, storeId, order.id);
    expect(current.version).toBe(2);
  });

  test("failed materialization releases the confirm claim", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);

    // Force the confirm batch to fail after the transition claim: the
    // duplicate (order, line, version) row aborts the atomic batch.
    await db.insert(orderItem).values({
      id: "orditem_conflict",
      storeId,
      orderId: order.id,
      itemId: order.items[0].id,
      version: 2,
      unitPrice: 4_000,
      quantity: 1,
    });

    await expect(
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: order.version,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const still = await getOrderEditForStore(db, storeId, order.id);
    expect(still.change.status).toBe("requested");
    const current = await getOrderById(db, storeId, order.id);
    expect(current.version).toBe(1);
    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    expect(collection.amount).toBe(4_000);
    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.eventType, "order.edited")
        )
      );
    expect(events).toHaveLength(0);
  });

  test("replacing shipping preserves the order method mapping", async () => {
    const order = await seedOrder();
    const originalMethodId = order.shippingMethods[0].id;
    const edit = await createOrderEditForStore(db, storeId, order.id);

    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_shipping_method",
      name: "Express",
      amount: 1_500,
    });

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(after.shippingMethods).toHaveLength(1);
    expect(after.shippingMethods[0].id).toBe(originalMethodId);
    expect(after.shippingMethods[0].name).toBe("Express");
    expect(after.shippingMethods[0].amount).toBe(1_500);
  });

  test("canceling after confirm conflicts and leaves the confirmed order", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);
    const confirmed = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );

    await expect(
      cancelOrderEditForStore(db, storeId, edit.change.id)
    ).rejects.toMatchObject({ type: "conflict" });

    const current = await getOrderById(db, storeId, order.id);
    expect(current.version).toBe(confirmed.version);
    expect(current.version).toBe(2);
  });

  test("confirming after cancel conflicts and leaves the order untouched", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);
    await cancelOrderEditForStore(db, storeId, edit.change.id);

    await expect(
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: order.version,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const current = await getOrderById(db, storeId, order.id);
    expect(current.version).toBe(1);
    const [change] = await db
      .select()
      .from(orderChange)
      .where(eq(orderChange.id, edit.change.id));
    expect(change.status).toBe("canceled");
  });

  test("a canceled order is not overwritten by confirm", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);
    await db
      .update(orderTable)
      .set({ status: "canceled" })
      .where(eq(orderTable.id, order.id));

    await expect(
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: order.version,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const current = await getOrderById(db, storeId, order.id);
    expect(current.version).toBe(1);
    expect(current.status).toBe("canceled");
    const still = await getOrderEditForStore(db, storeId, order.id);
    expect(still.change.status).toBe("requested");
  });

  test("a stale cart snapshot conflicts instead of losing a staged action", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);
    const staleCartUpdatedAt = edit.cart.updatedAt;

    await new Promise((resolve) => setTimeout(resolve, 10));
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    });

    await expect(
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: order.version,
        expectedCartUpdatedAt: staleCartUpdatedAt,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const still = await getOrderEditForStore(db, storeId, order.id);
    expect(still.change.status).toBe("requested");
    expect(still.cart.items[0].quantity).toBe(2);

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      {
        expectedVersion: order.version,
        expectedCartUpdatedAt: still.cart.updatedAt,
      }
    );
    expect(after.items[0].quantity).toBe(2);
  });

  test("adds a new order line and reserves its inventory", async () => {
    const order = await seedOrder({
      quantity: 1,
      manageInventory: true,
      stockedQuantity: 10,
    });
    expect(await reservedTotal(order.items[0].id)).toBe(1);
    const secondVariantId = await seedSecondVariant();
    await enableSecondVariantInventory(secondVariantId);

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "add_item",
      variantId: secondVariantId,
      quantity: 2,
    });

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(after.items).toHaveLength(2);

    const added = after.items.find((item) => item.id !== order.items[0].id);
    expect(added?.quantity).toBe(2);
    expect(await reservedTotal(added!.id)).toBe(2);
    expect(await inventoryReserved()).toBe(1);
    expect(await inventoryReserved("ilev_second")).toBe(2);
  });

  test("removes a line and releases its reservations", async () => {
    const order = await seedOrder({
      quantity: 2,
      manageInventory: true,
      stockedQuantity: 10,
    });
    expect(await reservedTotal(order.items[0].id)).toBe(2);
    expect(await inventoryReserved()).toBe(2);

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "remove_item",
      itemId: edit.cart.items[0].id,
    });

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(after.items[0].quantity).toBe(0);
    expect(await reservedTotal(order.items[0].id)).toBe(0);
    expect(await inventoryReserved()).toBe(0);
  });

  test("partially reducing a partially fulfilled line keeps the remainder reserved", async () => {
    const order = await seedOrder({
      quantity: 5,
      manageInventory: true,
      stockedQuantity: 10,
    });
    expect(await reservedTotal(order.items[0].id)).toBe(5);

    // Simulate fulfillment consuming 2 units: the consumed row is
    // soft-deleted and a remainder row of 3 is inserted (as the fulfillment
    // service does). Reserved stock is now 3 for an ordered quantity of 5.
    const [reservation] = await db
      .select()
      .from(reservationItem)
      .where(eq(reservationItem.lineItemId, order.items[0].id));
    await db
      .update(reservationItem)
      .set({ deletedAt: new Date() })
      .where(eq(reservationItem.id, reservation.id));
    await db.insert(reservationItem).values({
      id: "resitem_remainder",
      storeId,
      inventoryItemId: reservation.inventoryItemId,
      lineItemId: order.items[0].id,
      locationId: reservation.locationId,
      quantity: 3,
      allowBackorder: false,
    });
    await db
      .update(orderItem)
      .set({ fulfilledQuantity: 2 })
      .where(
        and(
          eq(orderItem.storeId, storeId),
          eq(orderItem.orderId, order.id),
          eq(orderItem.version, 1)
        )
      );
    expect(await reservedTotal(order.items[0].id)).toBe(3);

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 3,
    });

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(after.items[0].quantity).toBe(3);
    expect(after.items[0].fulfilledQuantity).toBe(2);
    // 5 ordered - 2 fulfilled = 3 reserved; reducing the order to 3 leaves
    // 1 unfulfilled unit (not a full 3-unit reservation).
    expect(await reservedTotal(order.items[0].id)).toBe(1);
    expect(await inventoryReserved()).toBe(1);
  });
});

describe("order edit fulfillment guards", () => {
  test("rejects shipping changes once a fulfillment shipped", async () => {
    const order = await seedOrder();
    await db.insert(fulfillment).values({
      id: "ful_shipped",
      storeId,
      orderId: order.id,
      requiresShipping: true,
      shippedAt: new Date(),
    });

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await expect(
      addOrderEditActionForStore(db, storeId, edit.change.id, {
        action: "set_shipping_method",
        name: "Express",
        amount: 1_500,
      })
    ).rejects.toMatchObject({ type: "conflict" });
    await expect(
      addOrderEditActionForStore(db, storeId, edit.change.id, {
        action: "remove_shipping_method",
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("rejects removing shipping while shippable lines remain", async () => {
    const order = await seedOrder();
    const edit = await createOrderEditForStore(db, storeId, order.id);

    await expect(
      addOrderEditActionForStore(db, storeId, edit.change.id, {
        action: "remove_shipping_method",
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("requires acknowledgement for address changes after shipping", async () => {
    const order = await seedOrder({ withAddress: true });
    await db.insert(fulfillment).values({
      id: "ful_shipped_address",
      storeId,
      orderId: order.id,
      requiresShipping: true,
      shippedAt: new Date(),
    });

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_shipping_address",
      address: {
        firstName: "New",
        address1: "2 New Rd",
        city: "Test",
        countryCode: "us",
      },
    });

    await expect(
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: order.version,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const after = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      {
        expectedVersion: order.version,
        acknowledgeShippedAddressChange: true,
      }
    );
    expect(after.shippingAddress?.address1).toBe("2 New Rd");
  });
});

describe("order edit promotions", () => {
  test("applying and removing a promotion adjusts usage", async () => {
    const order = await seedOrder();
    const created = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "EDIT10",
        status: "active",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "apply_promotion",
      code: "EDIT10",
    });

    const staged = await getOrderEditForStore(db, storeId, order.id);
    expect(staged.cart.discountTotal).toBe(400);
    expect(staged.cart.promotions.map((entry) => entry.id)).toContain(
      created.id
    );

    const afterApply = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(afterApply.discountTotal).toBe(400);
    expect(afterApply.total).toBe(3_600);

    let [promotionRow] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, created.id));
    expect(promotionRow.used).toBe(1);

    // The promotion is seeded into the next edit and can be removed; usage
    // is decremented exactly once.
    const secondEdit = await createOrderEditForStore(
      db,
      storeId,
      order.id
    );
    expect(
      secondEdit.cart.promotions.map((entry) => entry.id)
    ).toContain(created.id);
    await addOrderEditActionForStore(db, storeId, secondEdit.change.id, {
      action: "remove_promotion",
      promotionId: created.id,
    });

    const afterRemove = await confirmOrderEditForStore(
      db,
      storeId,
      secondEdit.change.id,
      { expectedVersion: afterApply.version }
    );
    expect(afterRemove.discountTotal).toBe(0);
    expect(afterRemove.total).toBe(4_000);

    [promotionRow] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, created.id));
    expect(promotionRow.used).toBe(0);
  });

  test("quantity changes adjust campaign spend without reusing the code", async () => {
    const order = await seedOrder();
    await db.insert(campaign).values({
      id: "camp_edit",
      storeId,
      name: "Edit campaign",
      budgetType: "spend",
      budgetLimit: 100_000,
      budgetUsed: 0,
    });
    const created = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "SPEND10",
        status: "active",
        campaignId: "camp_edit",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 2,
    });
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "apply_promotion",
      code: "SPEND10",
    });
    const afterApply = await confirmOrderEditForStore(
      db,
      storeId,
      edit.change.id,
      { expectedVersion: order.version }
    );
    expect(afterApply.discountTotal).toBe(800);

    let [promotionRow] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, created.id));
    expect(promotionRow.used).toBe(1);
    let [campaignRow] = await db
      .select()
      .from(campaign)
      .where(eq(campaign.id, "camp_edit"));
    expect(campaignRow.budgetUsed).toBe(800);

    const secondEdit = await createOrderEditForStore(
      db,
      storeId,
      order.id
    );
    await addOrderEditActionForStore(db, storeId, secondEdit.change.id, {
      action: "set_quantity",
      itemId: secondEdit.cart.items[0].id,
      quantity: 1,
    });
    const afterShrink = await confirmOrderEditForStore(
      db,
      storeId,
      secondEdit.change.id,
      { expectedVersion: afterApply.version }
    );
    expect(afterShrink.discountTotal).toBe(400);

    [promotionRow] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, created.id));
    expect(promotionRow.used).toBe(1);
    [campaignRow] = await db
      .select()
      .from(campaign)
      .where(eq(campaign.id, "camp_edit"));
    expect(campaignRow.budgetUsed).toBe(400);
  });

  test("canceling an edit does not change promotion usage", async () => {
    const order = await seedOrder();
    const created = await createPromotionForStore(
      db,
      storeId,
      createPromotionSchema.parse({
        code: "CANCEL10",
        status: "active",
        applicationMethod: {
          type: "percentage",
          targetType: "order",
          value: 10,
        },
      })
    );

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "apply_promotion",
      code: "CANCEL10",
    });
    await cancelOrderEditForStore(db, storeId, edit.change.id);

    const [promotionRow] = await db
      .select()
      .from(promotion)
      .where(eq(promotion.id, created.id));
    expect(promotionRow.used).toBe(0);
  });
});

describe("order edit HTTP routes", () => {
  test("creates, stages, confirms and grows the collection", async () => {
    const order = await seedOrder();
    const email = "owner@example.com";
    const cookie = await signUpAndSignIn(email);
    await addStoreMember(storeId, email, "owner");
    await db.insert(store).values({
      id: "str_other",
      name: "Other store",
      handle: "other-store",
    });
    await addStoreMember("str_other", email, "owner");

    async function request(
      path: string,
      init: RequestInit = {},
      store: string = storeId
    ): Promise<Response> {
      const headers = new Headers(init.headers);
      headers.set("cookie", cookie);
      headers.set("x-store-id", store);
      if (init.body !== undefined) {
        headers.set("Content-Type", "application/json");
      }
      return await app.request(
        `http://localhost/api${path}`,
        { ...init, headers },
        env
      );
    }

    const created = await request(`/orders/${order.id}/edits`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      orderEdit: {
        change: { id: string; status: string };
        cart: { items: { id: string }[] };
      };
    };
    const editBody = createdBody.orderEdit;
    expect(editBody.change.status).toBe("requested");

    const current = await request(`/orders/${order.id}/edits/current`);
    expect(current.status).toBe(200);
    const currentBody = (await current.json()) as {
      orderEdit: { change: { id: string } };
    };
    expect(currentBody.orderEdit.change.id).toBe(editBody.change.id);

    const crossStoreAction = await request(
      `/order-edits/${editBody.change.id}/actions`,
      {
        method: "POST",
        body: JSON.stringify({
          action: "set_quantity",
          itemId: editBody.cart.items[0].id,
          quantity: 2,
        }),
      },
      "str_other"
    );
    expect(crossStoreAction.status).toBe(404);

    const crossStoreConfirm = await request(
      `/order-edits/${editBody.change.id}/confirm`,
      {
        method: "POST",
        body: JSON.stringify({ expectedVersion: 1 }),
      },
      "str_other"
    );
    expect(crossStoreConfirm.status).toBe(404);

    const staged = await request(
      `/order-edits/${editBody.change.id}/actions`,
      {
        method: "POST",
        body: JSON.stringify({
          action: "set_quantity",
          itemId: editBody.cart.items[0].id,
          quantity: 2,
        }),
      }
    );
    expect(staged.status).toBe(200);
    const stagedBody = (await staged.json()) as {
      orderEdit: { change: { id: string; status: string } };
    };
    expect(stagedBody.orderEdit.change.id).toBe(editBody.change.id);
    expect(stagedBody.orderEdit.change.status).toBe("requested");

    const confirmed = await request(
      `/order-edits/${editBody.change.id}/confirm`,
      {
        method: "POST",
        headers: { "Idempotency-Key": "http-confirm-1" },
        body: JSON.stringify({ expectedVersion: 1 }),
      }
    );
    expect(confirmed.status).toBe(200);
    const confirmedBody = (await confirmed.json()) as {
      order: OrderDTO;
    };
    expect(confirmedBody.order.version).toBe(2);
    expect(confirmedBody.order.total).toBe(8_000);

    const [collection] = await db
      .select()
      .from(paymentCollection)
      .where(eq(paymentCollection.orderId, order.id));
    expect(collection.amount).toBe(8_000);

    const second = await request(
      `/order-edits/${editBody.change.id}/confirm`,
      {
        method: "POST",
        body: JSON.stringify({ expectedVersion: 1 }),
      }
    );
    expect(second.status).toBe(409);

    const replayed = await request(
      `/order-edits/${editBody.change.id}/confirm`,
      {
        method: "POST",
        body: JSON.stringify({
          expectedVersion: 1,
          idempotencyKey: "http-confirm-1",
        }),
      }
    );
    expect(replayed.status).toBe(200);
    const replayedBody = (await replayed.json()) as { order: OrderDTO };
    expect(replayedBody.order.id).toBe(order.id);
    expect(replayedBody.order.version).toBe(2);

    const nextEdit = await request(`/orders/${order.id}/edits`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(nextEdit.status).toBe(201);
    const nextEditBody = (await nextEdit.json()) as {
      orderEdit: { change: { id: string } };
    };
    const canceled = await request(
      `/order-edits/${nextEditBody.orderEdit.change.id}/cancel`,
      { method: "POST" }
    );
    expect(canceled.status).toBe(200);
    const canceledBody = (await canceled.json()) as {
      orderChange: OrderChangeDTO;
    };
    expect(canceledBody.orderChange.status).toBe("canceled");

    const otherStore = await request(
      `/orders/${order.id}/edits/current`,
      {},
      "str_other"
    );
    expect(otherStore.status).toBe(404);
  });
});

describe("order edit gift card guard", () => {
  test("rejects an edit below the carried gift card total and leaves the order unchanged", async () => {
    const order = await seedOrder({ quantity: 2 });
    expect(order.total).toBe(8_000);

    // Simulate a fully gift-card-tendered order: the tender is carried on the
    // summary but never appears on the hidden edit cart.
    const [summary] = await db
      .select()
      .from(orderSummary)
      .where(
        and(
          eq(orderSummary.storeId, storeId),
          eq(orderSummary.orderId, order.id),
          eq(orderSummary.version, order.version)
        )
      );
    await db
      .update(orderSummary)
      .set({
        totals: { ...summary.totals, giftCardTotal: order.total },
      })
      .where(eq(orderSummary.id, summary.id));
    await db
      .update(orderTable)
      .set({ paymentStatus: "captured", status: "completed" })
      .where(eq(orderTable.id, order.id));

    const before = await getOrderById(db, storeId, order.id);
    expect(before.giftCardTotal).toBe(8_000);

    const edit = await createOrderEditForStore(db, storeId, order.id);
    await addOrderEditActionForStore(db, storeId, edit.change.id, {
      action: "set_quantity",
      itemId: edit.cart.items[0].id,
      quantity: 1,
    });

    await expect(
      confirmOrderEditForStore(db, storeId, edit.change.id, {
        expectedVersion: before.version,
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "gift_card_total_exceeded",
    });

    const after = await getOrderById(db, storeId, order.id);
    expect(after.version).toBe(before.version);
    expect(after.total).toBe(8_000);
    expect(after.items[0].quantity).toBe(2);
    expect(after.giftCardTotal).toBe(8_000);

    const [changeRow] = await db
      .select()
      .from(orderChange)
      .where(eq(orderChange.id, edit.change.id));
    expect(changeRow.status).toBe("requested");

    const itemVersions = await db
      .select()
      .from(orderItem)
      .where(eq(orderItem.orderId, order.id));
    expect(itemVersions.map((row) => row.version)).toEqual([1]);
  });
});
