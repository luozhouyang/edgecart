import {
  addCartShippingMethod,
  addLineItemToCart,
  applyCartPromotion,
  createCartForStore,
  deleteCartLineItem,
  deleteCartShippingMethod,
  getCartForStore,
  removeCartPromotion,
  updateCartForStore,
  updateCartLineItem,
} from "@edgecart/commerce-cart";
import {
  CommerceError,
  ID_PREFIX,
  cart as cartTable,
  cartLineItem,
  cartShippingMethod,
  isUniqueViolation,
  newId,
  order,
  orderAddress,
  orderChange,
  orderChangeAction,
  orderItem,
  orderLineItem,
  orderLineItemAdjustment,
  orderLineItemTaxLine,
  orderShipping,
  orderShippingMethod,
  orderShippingMethodAdjustment,
  orderShippingMethodTaxLine,
  orderSummary,
  paymentCollection,
  productVariantInventoryItem,
  reservationItem,
  salesChannel,
  toOrderChangeDTO,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  OrderChangeRow,
} from "@edgecart/commerce-core";
import type {
  CartAddressDTO,
  CartDTO,
  CartLineItemDTO,
  CartShippingMethodDTO,
  Metadata,
  OrderAddressDTO,
  OrderChangeDTO,
  OrderDTO,
  OrderEditActionRequest,
  OrderEditDTO,
  OrderLineItemDTO,
  OrderShippingMethodDTO,
  OrderTotalsDTO,
} from "@edgecart/contract";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  orderAddressValues,
  orderLineItemValues,
  orderShippingMethodValues,
  planReservations,
  resolveInitialPaymentStatus,
} from "./_checkout";
import { getOrderById } from "./reads";

/**
 * Order editing stages every change on a hidden working cart. The order
 * (and its versioned `order_item` / `order_summary` rows) is only touched
 * when the edit is confirmed, which materializes a new version from the cart.
 *
 * The working cart is never exposed through the storefront: it carries an
 * `orderEdit` metadata flag and the public cart routes reject it, just like
 * draft carts.
 */

export interface ConfirmOrderEditInput {
  /** Version the admin saw when the edit was staged. */
  expectedVersion: number;
}

export async function createOrderEditForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<OrderEditDTO> {
  const current = await getOrderById(db, storeId, orderId);

  if (
    current.status === "draft" ||
    current.status === "canceled" ||
    current.status === "archived"
  ) {
    throw new CommerceError("conflict", "Order cannot be edited");
  }

  // The partial unique index is the real guard; this pre-check produces a
  // clearer error for the common, non-racing case.
  const active = await getActiveEditRow(db, storeId, orderId);
  if (active) {
    throw new CommerceError("conflict", "Order already has an active edit");
  }

  const changeId = newId(ID_PREFIX.orderChange);
  const cart = await createCartForStore(
    db,
    storeId,
    await storeSalesChannelIds(db, storeId),
    {
      regionId: current.regionId ?? undefined,
      customerId: current.customerId ?? undefined,
      salesChannelId: current.salesChannelId ?? undefined,
      email: current.email ?? undefined,
      currencyCode: current.currencyCode,
      locale: current.locale ?? undefined,
      metadata: { orderEdit: true, orderChangeId: changeId },
    }
  );

  try {
    for (const item of current.items.filter((item) => item.quantity > 0)) {
      await db
        .insert(cartLineItem)
        .values(cartLineValuesFromOrderItem(item, cart.id, storeId));
    }
    for (const method of current.shippingMethods) {
      await db
        .insert(cartShippingMethod)
        .values(
          cartShippingMethodValuesFromOrderMethod(method, cart.id, storeId)
        );
    }

    const now = new Date();
    await db.batch([
      db.insert(orderChange).values({
        id: changeId,
        storeId,
        orderId,
        type: "edit",
        status: "requested",
        version: current.version,
        cartId: cart.id,
        requestedAt: now,
      }),
      buildOutboxEventStatement(db, {
        storeId,
        eventType: "order.edit_requested",
        aggregateType: "order_change",
        aggregateId: changeId,
        payload: {
          order_change_id: changeId,
          order_id: orderId,
          cart_id: cart.id,
          version: current.version,
        },
      }),
    ]);
  } catch (error) {
    // A concurrent create won the partial unique index; remove the hidden
    // cart this request created so it does not linger unreferenced.
    try {
      await db
        .delete(cartTable)
        .where(
          and(eq(cartTable.storeId, storeId), eq(cartTable.id, cart.id))
        );
    } catch {
      // Best effort cleanup.
    }
    if (isUniqueViolation(error)) {
      throw new CommerceError("conflict", "Order already has an active edit");
    }
    throw error;
  }

  return await getOrderEditForStore(db, storeId, orderId);
}

export async function getOrderEditForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<OrderEditDTO> {
  // Distinguish a missing/other-store order (404) from an order without an
  // active edit (also 404, but with the edit-specific message).
  await getOrderById(db, storeId, orderId);

  const row = await getActiveEditRow(db, storeId, orderId);
  if (!row?.cartId) {
    throw new CommerceError("not_found", "Order edit not found");
  }

  const change = await loadChangeDTO(db, storeId, row);
  const cart = await getCartForStore(db, storeId, row.cartId);
  return { change, cart, actions: change.actions };
}

export async function cancelOrderEditForStore(
  db: CommerceDatabase,
  storeId: string,
  changeId: string
): Promise<OrderChangeDTO> {
  const row = await getChangeRow(db, storeId, changeId);

  if (row.type !== "edit") {
    throw new CommerceError("conflict", "Order change is not an edit");
  }

  // Canceling an already canceled edit is a no-op, which makes retries safe.
  if (row.status === "canceled") {
    return await loadChangeDTO(db, storeId, row);
  }
  if (row.status !== "requested") {
    throw new CommerceError(
      "conflict",
      `Order edit is ${row.status} and cannot be canceled`
    );
  }

  const now = new Date();
  const statements: BatchItem<"sqlite">[] = [
    db
      .update(orderChange)
      .set({ status: "canceled", canceledAt: now })
      .where(
        and(
          eq(orderChange.storeId, storeId),
          eq(orderChange.id, changeId),
          eq(orderChange.status, "requested")
        )
      ),
  ];

  if (row.cartId) {
    statements.push(
      db
        .delete(cartTable)
        .where(
          and(
            eq(cartTable.storeId, storeId),
            eq(cartTable.id, row.cartId)
          )
        )
    );
  }

  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "order.edit_canceled",
      aggregateType: "order_change",
      aggregateId: changeId,
      payload: {
        order_change_id: changeId,
        order_id: row.orderId,
        cart_id: row.cartId,
      },
    })
  );

  await db.batch([statements[0]!, ...statements.slice(1)]);

  const updated = await getChangeRow(db, storeId, changeId);
  if (updated.status !== "canceled") {
    // A confirm (or another transition) won the race; the status predicate
    // above prevented this request from overwriting it.
    throw new CommerceError(
      "conflict",
      `Order edit is ${updated.status} and cannot be canceled`
    );
  }

  return await loadChangeDTO(db, storeId, updated);
}

export async function addOrderEditActionForStore(
  db: CommerceDatabase,
  storeId: string,
  changeId: string,
  input: OrderEditActionRequest
): Promise<OrderEditDTO> {
  const change = await getChangeRow(db, storeId, changeId);

  if (
    change.type !== "edit" ||
    change.status !== "requested" ||
    !change.cartId
  ) {
    throw new CommerceError("conflict", "Order edit is not editable");
  }

  switch (input.action) {
    case "add_item":
      await addLineItemToCart(db, storeId, change.cartId, {
        variantId: input.variantId,
        quantity: input.quantity,
      });
      break;
    case "set_quantity":
      await updateCartLineItem(
        db,
        storeId,
        change.cartId,
        input.itemId,
        { quantity: input.quantity }
      );
      break;
    case "remove_item":
      await deleteCartLineItem(db, storeId, change.cartId, input.itemId);
      break;
    case "set_shipping_method": {
      // "set" replaces the staged methods instead of adding a second one.
      const cart = await getCartForStore(db, storeId, change.cartId);
      for (const method of cart.shippingMethods) {
        await deleteCartShippingMethod(
          db,
          storeId,
          change.cartId,
          method.id
        );
      }
      await addCartShippingMethod(db, storeId, change.cartId, {
        shippingOptionId: input.shippingOptionId,
        name: input.name,
        amount: input.amount,
        isTaxInclusive: input.isTaxInclusive ?? false,
      });
      break;
    }
    case "remove_shipping_method": {
      const cart = await getCartForStore(db, storeId, change.cartId);
      for (const method of cart.shippingMethods) {
        await deleteCartShippingMethod(
          db,
          storeId,
          change.cartId,
          method.id
        );
      }
      break;
    }
    case "set_shipping_address":
      await updateCartForStore(db, storeId, change.cartId, {
        shippingAddress: input.address,
      });
      break;
    case "set_billing_address":
      await updateCartForStore(db, storeId, change.cartId, {
        billingAddress: input.address,
      });
      break;
    case "set_email":
      await updateCartForStore(db, storeId, change.cartId, {
        email: input.email,
      });
      break;
    case "apply_promotion":
      await applyCartPromotion(db, storeId, change.cartId, {
        code: input.code,
      });
      break;
    case "remove_promotion":
      await removeCartPromotion(
        db,
        storeId,
        change.cartId,
        input.promotionId
      );
      break;
    default:
      throw new CommerceError("invalid_data", "Unknown order edit action");
  }

  await db.insert(orderChangeAction).values({
    id: newId(ID_PREFIX.orderChangeAction),
    storeId,
    orderChangeId: changeId,
    orderId: change.orderId,
    action: input.action,
    reference: "cart",
    referenceId: change.cartId,
    details: input as never,
  });

  return await getOrderEditForStore(db, storeId, change.orderId);
}

export async function confirmOrderEditForStore(
  db: CommerceDatabase,
  storeId: string,
  changeId: string,
  input: ConfirmOrderEditInput
): Promise<OrderDTO> {
  const changeRow = await getChangeRow(db, storeId, changeId);

  if (
    changeRow.type !== "edit" ||
    changeRow.status !== "requested" ||
    !changeRow.cartId
  ) {
    throw new CommerceError("conflict", "Order edit is not confirmable");
  }

  const current = await getOrderById(db, storeId, changeRow.orderId);
  if (
    current.status === "draft" ||
    current.status === "canceled" ||
    current.status === "archived"
  ) {
    throw new CommerceError("conflict", "Order cannot be edited");
  }

  if (
    current.version !== changeRow.version ||
    current.version !== input.expectedVersion
  ) {
    throw new CommerceError(
      "conflict",
      "Order changed since the edit was created"
    );
  }

  const edit = await getCartForStore(db, storeId, changeRow.cartId);
  const nextVersion = current.version + 1;
  const collection = await loadOrderCollection(db, storeId, current.id);
  const alreadyPaid = Math.max(
    collection?.authorizedAmount ?? 0,
    collection?.capturedAmount ?? 0
  );
  const differenceDue = Math.max(0, edit.total - alreadyPaid);

  const statements = await buildOrderEditStatements(
    db,
    storeId,
    current,
    edit,
    nextVersion,
    differenceDue
  );

  const shippingAddressId = resolveAddressSnapshot({
    db,
    storeId,
    customerId: current.customerId,
    current: current.shippingAddress,
    next: edit.shippingAddress,
    statements,
  });
  const billingAddressId = resolveAddressSnapshot({
    db,
    storeId,
    customerId: current.customerId,
    current: current.billingAddress,
    next: edit.billingAddress,
    statements,
  });

  const nextEmail =
    edit.email === current.email ? current.email : edit.email;

  statements.push(
    db
      .update(order)
      .set({
        version: nextVersion,
        paymentStatus: resolveInitialPaymentStatus(collection, edit.total),
        email: nextEmail,
        shippingAddressId,
        billingAddressId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(order.storeId, storeId),
          eq(order.id, current.id),
          eq(order.version, current.version)
        )
      ),
    db
      .update(orderChange)
      .set({
        status: "confirmed",
        version: nextVersion,
        confirmedAt: new Date(),
      })
      .where(
        and(
          eq(orderChange.storeId, storeId),
          eq(orderChange.id, changeId),
          eq(orderChange.status, "requested")
        )
      ),
    db
      .delete(cartTable)
      .where(
        and(
          eq(cartTable.storeId, storeId),
          eq(cartTable.id, changeRow.cartId)
        )
      ),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "order.edited",
      aggregateType: "order",
      aggregateId: current.id,
      payload: {
        order_id: current.id,
        change_id: changeId,
        version: nextVersion,
        difference_due: differenceDue,
      },
    })
  );

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "conflict",
        "Order changed since the edit was created"
      );
    }
    throw error;
  }

  const confirmed = await getChangeRow(db, storeId, changeId);
  if (confirmed.status !== "confirmed") {
    throw new CommerceError(
      "conflict",
      "Order changed since the edit was created"
    );
  }

  return await getOrderById(db, storeId, current.id);
}

// ---------------------------------------------------------------------------
// new-version materialization
// ---------------------------------------------------------------------------

async function buildOrderEditStatements(
  db: CommerceDatabase,
  storeId: string,
  current: OrderDTO,
  edit: CartDTO,
  nextVersion: number,
  differenceDue: number
): Promise<BatchItem<"sqlite">[]> {
  const statements: BatchItem<"sqlite">[] = [];

  const editByLine = new Map<string, CartLineItemDTO>();
  for (const item of edit.items) {
    const lineId = orderLineItemIdFromMetadata(item.metadata);
    if (lineId) {
      editByLine.set(lineId, item);
    }
  }

  for (const item of current.items) {
    const target = editByLine.get(item.id);
    const quantity = target?.quantity ?? 0;
    const floor = Math.max(
      item.fulfilledQuantity,
      item.shippedQuantity,
      item.deliveredQuantity,
      item.returnRequestedQuantity
    );
    if (quantity < floor) {
      throw new CommerceError(
        "conflict",
        `Cannot reduce ${item.title} below its fulfilled quantity`
      );
    }

    statements.push(
      db.insert(orderItem).values({
        id: newId(ID_PREFIX.orderItem),
        storeId,
        orderId: current.id,
        itemId: item.id,
        version: nextVersion,
        unitPrice: target?.unitPrice ?? item.unitPrice,
        compareAtUnitPrice:
          target?.compareAtUnitPrice ?? item.compareAtUnitPrice,
        quantity,
        fulfilledQuantity: item.fulfilledQuantity,
        shippedQuantity: item.shippedQuantity,
        deliveredQuantity: item.deliveredQuantity,
        returnRequestedQuantity: item.returnRequestedQuantity,
        returnReceivedQuantity: item.returnReceivedQuantity,
        returnDismissedQuantity: item.returnDismissedQuantity,
        writtenOffQuantity: item.writtenOffQuantity,
      })
    );

    // `order_line_item` is the current snapshot read by the order DTO, so it
    // follows the new version just like adjustments and tax lines do.
    statements.push(
      db
        .update(orderLineItem)
        .set({
          quantity,
          unitPrice: target?.unitPrice ?? item.unitPrice,
          compareAtUnitPrice:
            target?.compareAtUnitPrice ?? item.compareAtUnitPrice,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(orderLineItem.storeId, storeId),
            eq(orderLineItem.orderId, current.id),
            eq(orderLineItem.id, item.id)
          )
        )
    );

    statements.push(
      ...lineAdjustmentStatements(db, storeId, current.id, item.id, target)
    );

    const delta = quantity - item.quantity;
    if (delta > 0 && target) {
      const plans = await planReservations(
        db,
        storeId,
        [{ ...target, quantity: delta }],
        new Map([[target.id, item.id]])
      );
      statements.push(
        ...reservationInsertStatements(
          db,
          storeId,
          current.id,
          item.id,
          plans
        )
      );
    } else if (delta < 0) {
      statements.push(
        ...(await reservationReductionStatements(
          db,
          storeId,
          item,
          quantity
        ))
      );
    }
  }

  const knownLineIds = new Set(current.items.map((item) => item.id));
  for (const extra of edit.items) {
    const lineId = orderLineItemIdFromMetadata(extra.metadata);
    if (lineId && knownLineIds.has(lineId)) {
      continue;
    }

    const newLineId = newId(ID_PREFIX.orderLineItem);
    statements.push(
      db
        .insert(orderLineItem)
        .values(orderLineItemValues(newLineId, current.id, storeId, extra)),
      db.insert(orderItem).values({
        id: newId(ID_PREFIX.orderItem),
        storeId,
        orderId: current.id,
        itemId: newLineId,
        version: nextVersion,
        unitPrice: extra.unitPrice,
        compareAtUnitPrice: extra.compareAtUnitPrice,
        quantity: extra.quantity,
      })
    );

    statements.push(
      ...adjustmentStatements(
        db,
        storeId,
        current.id,
        newLineId,
        extra.adjustments,
        extra.taxLines
      )
    );

    const plans = await planReservations(
      db,
      storeId,
      [extra],
      new Map([[extra.id, newLineId]])
    );
    statements.push(
      ...reservationInsertStatements(
        db,
        storeId,
        current.id,
        newLineId,
        plans
      )
    );
  }

  statements.push(
    db.insert(orderSummary).values({
      id: newId(ID_PREFIX.orderSummary),
      storeId,
      orderId: current.id,
      version: nextVersion,
      totals: pickTotals(edit, differenceDue),
    })
  );

  statements.push(
    ...shippingStatements(db, storeId, current, edit, nextVersion)
  );

  return statements;
}

/**
 * Replaces the adjustment/tax rows of a line that survives an edit.
 */
function lineAdjustmentStatements(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  itemId: string,
  target: CartLineItemDTO | undefined
): BatchItem<"sqlite">[] {
  return [
    db
      .delete(orderLineItemAdjustment)
      .where(
        and(
          eq(orderLineItemAdjustment.storeId, storeId),
          eq(orderLineItemAdjustment.orderId, orderId),
          eq(orderLineItemAdjustment.itemId, itemId)
        )
      ),
    db
      .delete(orderLineItemTaxLine)
      .where(
        and(
          eq(orderLineItemTaxLine.storeId, storeId),
          eq(orderLineItemTaxLine.orderId, orderId),
          eq(orderLineItemTaxLine.itemId, itemId)
        )
      ),
    ...adjustmentStatements(
      db,
      storeId,
      orderId,
      itemId,
      target?.adjustments ?? [],
      target?.taxLines ?? []
    ),
  ];
}

function adjustmentStatements(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  itemId: string,
  adjustments: CartLineItemDTO["adjustments"],
  taxLines: CartLineItemDTO["taxLines"]
): BatchItem<"sqlite">[] {
  const statements: BatchItem<"sqlite">[] = [];

  for (const adjustment of adjustments) {
    statements.push(
      db.insert(orderLineItemAdjustment).values({
        id: newId(ID_PREFIX.orderLineItemAdjustment),
        storeId,
        orderId,
        itemId,
        code: adjustment.code,
        promotionId: adjustment.promotionId,
        amount: adjustment.amount,
        isTaxInclusive: adjustment.isTaxInclusive,
        description: adjustment.description,
        providerId: adjustment.providerId,
      })
    );
  }

  for (const taxLine of taxLines) {
    statements.push(
      db.insert(orderLineItemTaxLine).values({
        id: newId(ID_PREFIX.orderLineItemTaxLine),
        storeId,
        orderId,
        itemId,
        description: taxLine.description,
        code: taxLine.code,
        rate: taxLine.rate,
        providerId: taxLine.providerId,
        taxRateId: taxLine.taxRateId,
      })
    );
  }

  return statements;
}

function reservationInsertStatements(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  lineItemId: string,
  plans: Awaited<ReturnType<typeof planReservations>>
): BatchItem<"sqlite">[] {
  return plans.map((plan) =>
    db.insert(reservationItem).values({
      id: plan.id,
      storeId,
      inventoryItemId: plan.inventoryItemId,
      lineItemId,
      locationId: plan.locationId,
      quantity: plan.quantity,
      allowBackorder: plan.allowBackorder,
      description: `Reservation for order ${orderId}`,
    })
  );
}

/**
 * Shrinks a line's reservations. SQLite only adjusts
 * `inventory_level.reserved_quantity` on reservation insert/delete, so a
 * quantity observed by `planReservations` cannot simply be rewritten:
 * existing rows are deleted (releasing stock) and re-inserted with the target
 * allocation, letting the triggers reserve the reduced amount in the same
 * batch.
 */
async function reservationReductionStatements(
  db: CommerceDatabase,
  storeId: string,
  item: OrderLineItemDTO,
  targetQuantity: number
): Promise<BatchItem<"sqlite">[]> {
  const rows = await db
    .select()
    .from(reservationItem)
    .where(
      and(
        eq(reservationItem.storeId, storeId),
        eq(reservationItem.lineItemId, item.id),
        isNull(reservationItem.deletedAt)
      )
    )
    .orderBy(asc(reservationItem.createdAt));

  if (rows.length === 0) {
    return [];
  }

  const requiredByInventoryItem = new Map<string, number>();
  if (item.variantId) {
    const links = await db
      .select({
        inventoryItemId: productVariantInventoryItem.inventoryItemId,
        requiredQuantity: productVariantInventoryItem.requiredQuantity,
      })
      .from(productVariantInventoryItem)
      .where(
        eq(productVariantInventoryItem.variantId, item.variantId)
      );
    for (const link of links) {
      requiredByInventoryItem.set(
        link.inventoryItemId,
        link.requiredQuantity
      );
    }
  }

  const byInventoryItem = new Map<
    string,
    (typeof rows)[number][]
  >();
  for (const row of rows) {
    const group = byInventoryItem.get(row.inventoryItemId) ?? [];
    group.push(row);
    byInventoryItem.set(row.inventoryItemId, group);
  }

  const targetRows: {
    inventoryItemId: string;
    locationId: string;
    quantity: number;
    allowBackorder: boolean;
  }[] = [];

  for (const [inventoryItemId, group] of byInventoryItem) {
    const required = requiredByInventoryItem.get(inventoryItemId) ?? 1;
    let remaining = targetQuantity * required;
    for (const row of group) {
      if (remaining <= 0) break;
      const take = Math.min(row.quantity, remaining);
      if (take > 0) {
        targetRows.push({
          inventoryItemId,
          locationId: row.locationId,
          quantity: take,
          allowBackorder: row.allowBackorder,
        });
      }
      remaining -= take;
    }
  }

  const statements: BatchItem<"sqlite">[] = rows.map((row) =>
    db
      .delete(reservationItem)
      .where(
        and(
          eq(reservationItem.storeId, storeId),
          eq(reservationItem.id, row.id)
        )
      )
  );

  for (const row of targetRows) {
    statements.push(
      db.insert(reservationItem).values({
        id: newId(ID_PREFIX.reservationItem),
        storeId,
        inventoryItemId: row.inventoryItemId,
        lineItemId: item.id,
        locationId: row.locationId,
        quantity: row.quantity,
        allowBackorder: row.allowBackorder,
        description: `Reservation for order ${item.orderId}`,
      })
    );
  }

  return statements;
}

/**
 * Keeps the order's (unversioned) shipping methods aligned with the edit
 * cart, and records a version mapping for the new order version.
 */
function shippingStatements(
  db: CommerceDatabase,
  storeId: string,
  current: OrderDTO,
  edit: CartDTO,
  nextVersion: number
): BatchItem<"sqlite">[] {
  const statements: BatchItem<"sqlite">[] = [];
  const targetedIds = new Set<string>();

  for (const method of edit.shippingMethods) {
    const seededId = orderShippingMethodIdFromMetadata(method.metadata);
    const methodId = seededId ?? newId(ID_PREFIX.orderShippingMethod);
    targetedIds.add(methodId);

    if (seededId) {
      statements.push(
        db
          .update(orderShippingMethod)
          .set({
            name: method.name,
            description: method.description,
            amount: method.amount,
            isTaxInclusive: method.isTaxInclusive,
            isCustomAmount: true,
            shippingOptionId: method.shippingOptionId,
            data: method.data,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(orderShippingMethod.storeId, storeId),
              eq(orderShippingMethod.orderId, current.id),
              eq(orderShippingMethod.id, methodId)
            )
          )
      );
    } else {
      statements.push(
        db
          .insert(orderShippingMethod)
          .values(
            orderShippingMethodValues(
              methodId,
              current.id,
              storeId,
              method
            )
          )
      );
    }

    statements.push(
      db
        .delete(orderShippingMethodAdjustment)
        .where(
          and(
            eq(orderShippingMethodAdjustment.storeId, storeId),
            eq(orderShippingMethodAdjustment.orderId, current.id),
            eq(
              orderShippingMethodAdjustment.shippingMethodId,
              methodId
            )
          )
        ),
      db
        .delete(orderShippingMethodTaxLine)
        .where(
          and(
            eq(orderShippingMethodTaxLine.storeId, storeId),
            eq(orderShippingMethodTaxLine.orderId, current.id),
            eq(orderShippingMethodTaxLine.shippingMethodId, methodId)
          )
        )
    );

    for (const adjustment of method.adjustments) {
      statements.push(
        db.insert(orderShippingMethodAdjustment).values({
          id: newId(ID_PREFIX.orderShippingMethodAdjustment),
          storeId,
          orderId: current.id,
          shippingMethodId: methodId,
          code: adjustment.code,
          promotionId: adjustment.promotionId,
          amount: adjustment.amount,
          isTaxInclusive: adjustment.isTaxInclusive,
          description: adjustment.description,
          providerId: adjustment.providerId,
        })
      );
    }
    for (const taxLine of method.taxLines) {
      statements.push(
        db.insert(orderShippingMethodTaxLine).values({
          id: newId(ID_PREFIX.orderShippingMethodTaxLine),
          storeId,
          orderId: current.id,
          shippingMethodId: methodId,
          description: taxLine.description,
          code: taxLine.code,
          rate: taxLine.rate,
          providerId: taxLine.providerId,
          taxRateId: taxLine.taxRateId,
        })
      );
    }

    statements.push(
      db.insert(orderShipping).values({
        id: newId(ID_PREFIX.orderShipping),
        storeId,
        orderId: current.id,
        version: nextVersion,
        shippingMethodId: methodId,
      })
    );
  }

  // Methods removed from the working cart disappear from the order too. The
  // delete cascades to their adjustments, tax lines and version mappings.
  for (const method of current.shippingMethods) {
    if (targetedIds.has(method.id)) {
      continue;
    }
    statements.push(
      db
        .delete(orderShippingMethod)
        .where(
          and(
            eq(orderShippingMethod.storeId, storeId),
            eq(orderShippingMethod.orderId, current.id),
            eq(orderShippingMethod.id, method.id)
          )
        )
    );
  }

  return statements;
}

// ---------------------------------------------------------------------------
// addresses / totals
// ---------------------------------------------------------------------------

const ADDRESS_FIELDS = [
  "company",
  "firstName",
  "lastName",
  "address1",
  "address2",
  "city",
  "countryCode",
  "province",
  "postalCode",
  "phone",
] as const;

function resolveAddressSnapshot(input: {
  db: CommerceDatabase;
  storeId: string;
  customerId: string | null;
  current: OrderAddressDTO | null;
  next: CartAddressDTO | null;
  statements: BatchItem<"sqlite">[];
}): string | null {
  const { current, next } = input;

  if (!next) {
    return null;
  }
  if (current && addressesEqual(current, next)) {
    return current.id;
  }

  const id = newId(ID_PREFIX.orderAddress);
  input.statements.push(
    input.db
      .insert(orderAddress)
      .values(
        orderAddressValues(
          id,
          input.storeId,
          input.customerId,
          next
        )
      )
  );
  return id;
}

function addressesEqual(
  current: OrderAddressDTO,
  next: CartAddressDTO
): boolean {
  return ADDRESS_FIELDS.every(
    (field) => (current[field] ?? null) === (next[field] ?? null)
  );
}

function pickTotals(cart: CartDTO, differenceDue: number): OrderTotalsDTO {
  return {
    itemTotal: cart.itemTotal,
    itemSubtotal: cart.itemSubtotal,
    itemTaxTotal: cart.itemTaxTotal,
    originalItemTotal: cart.originalItemTotal,
    originalItemSubtotal: cart.originalItemSubtotal,
    originalItemTaxTotal: cart.originalItemTaxTotal,
    shippingTotal: cart.shippingTotal,
    shippingSubtotal: cart.shippingSubtotal,
    shippingTaxTotal: cart.shippingTaxTotal,
    originalShippingTotal: cart.originalShippingTotal,
    originalShippingSubtotal: cart.originalShippingSubtotal,
    originalShippingTaxTotal: cart.originalShippingTaxTotal,
    discountTotal: cart.discountTotal,
    discountTaxTotal: cart.discountTaxTotal,
    giftCardTotal: cart.giftCardTotal,
    giftCardTaxTotal: cart.giftCardTaxTotal,
    total: cart.total,
    subtotal: cart.subtotal,
    taxTotal: cart.taxTotal,
    differenceDue,
  };
}

// ---------------------------------------------------------------------------
// seeding / loading helpers
// ---------------------------------------------------------------------------

function cartLineValuesFromOrderItem(
  item: OrderLineItemDTO,
  cartId: string,
  storeId: string
) {
  return {
    id: newId(ID_PREFIX.cartLineItem),
    storeId,
    cartId,
    title: item.title,
    subtitle: item.subtitle,
    thumbnail: item.thumbnail,
    quantity: item.quantity,
    variantId: item.variantId,
    productId: item.productId,
    productTitle: item.productTitle,
    productDescription: item.productDescription,
    productSubtitle: item.productSubtitle,
    productType: item.productType,
    productTypeId: item.productTypeId,
    productCollection: item.productCollection,
    productHandle: item.productHandle,
    variantSku: item.variantSku,
    variantBarcode: item.variantBarcode,
    variantTitle: item.variantTitle,
    variantOptionValues: item.variantOptionValues,
    requiresShipping: item.requiresShipping,
    isDiscountable: item.isDiscountable,
    isGiftcard: item.isGiftcard,
    isTaxInclusive: item.isTaxInclusive,
    isCustomPrice: item.isCustomPrice,
    compareAtUnitPrice: item.compareAtUnitPrice,
    unitPrice: item.unitPrice,
    metadata: {
      orderLineItemId: item.id,
      seedAdjustments: item.adjustments,
      seedTaxLines: item.taxLines,
    } as unknown as Metadata,
  };
}

function cartShippingMethodValuesFromOrderMethod(
  method: OrderShippingMethodDTO,
  cartId: string,
  storeId: string
) {
  return {
    id: newId(ID_PREFIX.cartShippingMethod),
    storeId,
    cartId,
    name: method.name,
    description: method.description,
    amount: method.amount,
    isTaxInclusive: method.isTaxInclusive,
    shippingOptionId: method.shippingOptionId,
    data: method.data,
    metadata: {
      orderShippingMethodId: method.id,
      seedAdjustments: method.adjustments,
      seedTaxLines: method.taxLines,
    } as unknown as Metadata,
  };
}

function orderLineItemIdFromMetadata(
  metadata: Metadata | null | undefined
): string | null {
  const value = metadata?.orderLineItemId;
  return typeof value === "string" ? value : null;
}

function orderShippingMethodIdFromMetadata(
  metadata: Metadata | null | undefined
): string | null {
  const value = metadata?.orderShippingMethodId;
  return typeof value === "string" ? value : null;
}

async function storeSalesChannelIds(
  db: CommerceDatabase,
  storeId: string
): Promise<string[]> {
  const rows = await db
    .select({ id: salesChannel.id })
    .from(salesChannel)
    .where(
      and(
        eq(salesChannel.storeId, storeId),
        isNull(salesChannel.deletedAt)
      )
    );
  return rows.map((row) => row.id);
}

async function getActiveEditRow(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<OrderChangeRow | null> {
  const [row] = await db
    .select()
    .from(orderChange)
    .where(
      and(
        eq(orderChange.storeId, storeId),
        eq(orderChange.orderId, orderId),
        eq(orderChange.type, "edit"),
        eq(orderChange.status, "requested")
      )
    )
    .orderBy(desc(orderChange.createdAt))
    .limit(1);
  return row ?? null;
}

async function getChangeRow(
  db: CommerceDatabase,
  storeId: string,
  changeId: string
): Promise<OrderChangeRow> {
  const [row] = await db
    .select()
    .from(orderChange)
    .where(
      and(
        eq(orderChange.storeId, storeId),
        eq(orderChange.id, changeId)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Order change not found");
  }
  return row;
}

async function loadChangeDTO(
  db: CommerceDatabase,
  storeId: string,
  row: OrderChangeRow
): Promise<OrderChangeDTO> {
  const actions = await db
    .select()
    .from(orderChangeAction)
    .where(
      and(
        eq(orderChangeAction.storeId, storeId),
        eq(orderChangeAction.orderChangeId, row.id)
      )
    )
    .orderBy(asc(orderChangeAction.createdAt));

  return toOrderChangeDTO(row, actions);
}

async function loadOrderCollection(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
) {
  const [row] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        eq(paymentCollection.orderId, orderId)
      )
    )
    .limit(1);
  return row;
}
