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
  campaign,
  cartAddress,
  cart as cartTable,
  cartLineItem,
  cartPromotion,
  cartShippingMethod,
  fulfillment,
  idempotencyKey as idempotencyKeyTable,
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
  paymentSession,
  productVariantInventoryItem,
  promotion,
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
import { buildCustomerStatsTotalAdjustmentStatement } from "@edgecart/commerce-sales";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  findIdempotency,
  IDEMPOTENCY_LOCK_MS,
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
  /**
   * Cart snapshot the admin acted on. Optional for clients that do not track
   * it; confirm always re-reads the cart row after claiming and conflicts if a
   * staged action landed in between.
   */
  expectedCartUpdatedAt?: string;
  /** Allow address changes after a fulfillment shipped/was delivered. */
  acknowledgeShippedAddressChange?: boolean;
  /** Replays the stored confirm response for retried requests. */
  idempotencyKey?: string;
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

  const seededAddressIds: string[] = [];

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

    // The edit cart must start from the same address/tax context as the
    // order. Without this, tax is recalculated tax-free and confirm would
    // wipe the order's addresses (and therefore its tax lines).
    const addressStatements: BatchItem<"sqlite">[] = [];
    let shippingAddressId: string | null = null;
    let billingAddressId: string | null = null;

    if (current.shippingAddress) {
      shippingAddressId = newId(ID_PREFIX.cartAddress);
      seededAddressIds.push(shippingAddressId);
      addressStatements.push(
        db.insert(cartAddress).values(
          cartAddressValuesFromOrderAddress(
            current.shippingAddress,
            shippingAddressId,
            storeId,
            current.customerId
          )
        )
      );
    }
    if (current.billingAddress) {
      billingAddressId = newId(ID_PREFIX.cartAddress);
      seededAddressIds.push(billingAddressId);
      addressStatements.push(
        db.insert(cartAddress).values(
          cartAddressValuesFromOrderAddress(
            current.billingAddress,
            billingAddressId,
            storeId,
            current.customerId
          )
        )
      );
    }
    if (addressStatements.length > 0) {
      addressStatements.push(
        db
          .update(cartTable)
          .set({ shippingAddressId, billingAddressId })
          .where(
            and(eq(cartTable.storeId, storeId), eq(cartTable.id, cart.id))
          )
      );
      const [firstAddressStatement, ...restAddressStatements] =
        addressStatements;
      if (firstAddressStatement) {
        await db.batch([firstAddressStatement, ...restAddressStatements]);
      }
    }

    await seedOrderPromotionsForEdit(db, storeId, current, cart.id);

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
    // cart (and the cart-local address rows, which have no FK to the cart)
    // so they do not linger unreferenced.
    try {
      if (seededAddressIds.length > 0) {
        await db
          .delete(cartAddress)
          .where(
            and(
              eq(cartAddress.storeId, storeId),
              inArray(cartAddress.id, seededAddressIds)
            )
          );
      }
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

  // Read the address ids before the CAS; the cart disappears with the cancel.
  const [cartRow] = row.cartId
    ? await db
        .select({
          shippingAddressId: cartTable.shippingAddressId,
          billingAddressId: cartTable.billingAddressId,
        })
        .from(cartTable)
        .where(
          and(
            eq(cartTable.storeId, storeId),
            eq(cartTable.id, row.cartId)
          )
        )
        .limit(1)
    : [];

  // Compare-and-swap: only one of confirm/cancel can own the transition.
  const now = new Date();
  const [claimed] = await db
    .update(orderChange)
    .set({ status: "canceled", canceledAt: now })
    .where(
      and(
        eq(orderChange.storeId, storeId),
        eq(orderChange.id, changeId),
        eq(orderChange.status, "requested")
      )
    )
    .returning({ id: orderChange.id });

  if (!claimed) {
    const updated = await getChangeRow(db, storeId, changeId);
    if (updated.status === "canceled") {
      return await loadChangeDTO(db, storeId, updated);
    }
    throw new CommerceError(
      "conflict",
      `Order edit is ${updated.status} and cannot be canceled`
    );
  }

  const addressIds = [
    cartRow?.shippingAddressId,
    cartRow?.billingAddressId,
  ].filter((id): id is string => Boolean(id));

  const statements: BatchItem<"sqlite">[] = [];
  if (addressIds.length > 0) {
    statements.push(
      db
        .delete(cartAddress)
        .where(
          and(
            eq(cartAddress.storeId, storeId),
            inArray(cartAddress.id, addressIds)
          )
        )
    );
  }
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

  // The outbox event is only written by the CAS winner and only when the
  // delete batch commits, so repeat cancels never re-emit it.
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

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    try {
      await revertCanceledClaim(db, storeId, changeId);
    } catch {
      // Preserve the delete-batch error.
    }
    throw error;
  }

  return await loadChangeDTO(
    db,
    storeId,
    await getChangeRow(db, storeId, changeId)
  );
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
      await assertNoShippedOrDeliveredFulfillment(
        db,
        storeId,
        change.orderId
      );
      // "set" replaces the staged methods instead of adding a second one.
      // Add (and therefore validate) the replacement first so a bad option/
      // price leaves the current staged methods intact.
      const cart = await getCartForStore(db, storeId, change.cartId);
      const previousMethods = cart.shippingMethods;
      const seededOrderMethodId = previousMethods
        .map((method) =>
          orderShippingMethodIdFromMetadata(method.metadata)
        )
        .find((id): id is string => Boolean(id));

      await addCartShippingMethod(db, storeId, change.cartId, {
        shippingOptionId: input.shippingOptionId,
        name: input.name,
        amount: input.amount,
        isTaxInclusive: input.isTaxInclusive ?? false,
        // Keep the version history pointing at the same order shipping
        // method; confirm then updates that row instead of creating a new
        // one and cascading the old history away.
        metadata: seededOrderMethodId
          ? ({ orderShippingMethodId: seededOrderMethodId } as Metadata)
          : undefined,
      });

      for (const method of previousMethods) {
        await deleteCartShippingMethod(
          db,
          storeId,
          change.cartId,
          method.id
        );
      }
      break;
    }
    case "remove_shipping_method": {
      await assertNoShippedOrDeliveredFulfillment(
        db,
        storeId,
        change.orderId
      );
      const cart = await getCartForStore(db, storeId, change.cartId);
      if (
        cart.items.some(
          (item) =>
            item.quantity > 0 &&
            item.requiresShipping &&
            !item.isGiftcard
        )
      ) {
        throw new CommerceError(
          "conflict",
          "Cannot remove shipping while shippable lines remain"
        );
      }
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

  // Touch the cart row in the same batch as the action record. Confirm uses
  // this timestamp to detect a staged action that commits after its read.
  const now = new Date();
  await db.batch([
    db.insert(orderChangeAction).values({
      id: newId(ID_PREFIX.orderChangeAction),
      storeId,
      orderChangeId: changeId,
      orderId: change.orderId,
      action: input.action,
      reference: "cart",
      referenceId: change.cartId,
      details: input as never,
    }),
    db
      .update(cartTable)
      .set({ updatedAt: now })
      .where(
        and(
          eq(cartTable.storeId, storeId),
          eq(cartTable.id, change.cartId)
        )
      ),
  ]);

  return await getOrderEditForStore(db, storeId, change.orderId);
}

export async function confirmOrderEditForStore(
  db: CommerceDatabase,
  storeId: string,
  changeId: string,
  input: ConfirmOrderEditInput
): Promise<OrderDTO> {
  const key = input.idempotencyKey?.trim();
  if (!key) {
    return await confirmOrderEditCore(db, storeId, changeId, input);
  }

  const requestPath = `/order-edits/${changeId}/confirm`;
  let idemId: string | null = null;
  const existing = await findIdempotency(
    db,
    storeId,
    key,
    requestPath
  );
  if (existing) {
    if (existing.responseBody) {
      return JSON.parse(existing.responseBody) as OrderDTO;
    }
    const lockedAt = existing.lockedAt?.getTime() ?? 0;
    if (Date.now() - lockedAt < IDEMPOTENCY_LOCK_MS) {
      throw new CommerceError(
        "conflict",
        "A request with this Idempotency-Key is already in progress"
      );
    }
    await db
      .update(idempotencyKeyTable)
      .set({ lockedAt: new Date() })
      .where(eq(idempotencyKeyTable.id, existing.id));
    idemId = existing.id;
  } else {
    const id = newId(ID_PREFIX.idempotencyKey);
    try {
      await db.insert(idempotencyKeyTable).values({
        id,
        storeId,
        key,
        requestPath,
        requestMethod: "POST",
        lockedAt: new Date(),
      });
      idemId = id;
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      const raced = await findIdempotency(db, storeId, key, requestPath);
      if (raced?.responseBody) {
        return JSON.parse(raced.responseBody) as OrderDTO;
      }
      throw new CommerceError(
        "conflict",
        "A request with this Idempotency-Key is already in progress"
      );
    }
  }

  try {
    const result = await confirmOrderEditCore(db, storeId, changeId, input);
    if (idemId) {
      await db
        .update(idempotencyKeyTable)
        .set({
          responseCode: 200,
          responseBody: JSON.stringify(result),
          lockedAt: null,
        })
        .where(eq(idempotencyKeyTable.id, idemId));
    }
    return result;
  } catch (error) {
    if (idemId) {
      try {
        await db
          .delete(idempotencyKeyTable)
          .where(eq(idempotencyKeyTable.id, idemId));
      } catch {
        // Best effort: allow the caller to retry with the same key.
      }
    }
    throw error;
  }
}

async function confirmOrderEditCore(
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

  if (
    input.expectedCartUpdatedAt !== undefined &&
    edit.updatedAt !== input.expectedCartUpdatedAt
  ) {
    throw new CommerceError(
      "conflict",
      "Order edit changed since it was read"
    );
  }

  // Gift-card tenders were settled against the original order total and are
  // not part of the hidden edit cart. An edit that shrinks the order below
  // the carried tender would leave money over-tendered with no automatic
  // refund, so fail closed until the merchant removes/refunds the tender or
  // keeps the total at or above it.
  if (edit.total < current.giftCardTotal) {
    throw new CommerceError(
      "conflict",
      "Edited order total is below the applied gift card total; remove or refund the gift card first",
      "gift_card_total_exceeded"
    );
  }

  // Spec 6.8: once anything has shipped/delivered, shipping changes and
  // address changes need an explicit acknowledgement.
  const shippedFulfillment = await hasShippedOrDeliveredFulfillment(
    db,
    storeId,
    current.id
  );
  const shippingChange = describeShippingChange(current, edit);
  if (shippedFulfillment && shippingChange.changed) {
    throw new CommerceError(
      "conflict",
      "Cannot change shipping after fulfillment has shipped"
    );
  }
  if (shippingChange.removed && hasShippableLines(edit.items)) {
    throw new CommerceError(
      "conflict",
      "Cannot remove shipping while shippable lines remain"
    );
  }
  const addressChanged =
    orderAddressChanged(current.shippingAddress, edit.shippingAddress) ||
    orderAddressChanged(current.billingAddress, edit.billingAddress);
  if (
    shippedFulfillment &&
    addressChanged &&
    !input.acknowledgeShippedAddressChange
  ) {
    throw new CommerceError(
      "conflict",
      "Address changes on a shipped order must be acknowledged"
    );
  }

  const nextVersion = current.version + 1;
  const collection = await loadOrderCollection(
    db,
    storeId,
    current.id,
    current.cartId
  );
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
  const nextTotals = pickTotals(edit, differenceDue, current.giftCardTotal);
  const oldTotals = current.summary?.totals ?? totalsFromOrderDTO(current);
  const actionRows = await db
    .select({
      id: orderChangeAction.id,
      action: orderChangeAction.action,
      reference: orderChangeAction.reference,
      referenceId: orderChangeAction.referenceId,
      amount: orderChangeAction.amount,
      details: orderChangeAction.details,
    })
    .from(orderChangeAction)
    .where(
      and(
        eq(orderChangeAction.storeId, storeId),
        eq(orderChangeAction.orderChangeId, changeId),
        eq(orderChangeAction.orderId, current.id)
      )
    )
    .orderBy(asc(orderChangeAction.createdAt), asc(orderChangeAction.id));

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
    ...(await buildPromotionUsageDeltaStatements(
      db,
      storeId,
      current,
      edit
    ))
  );

  // Collection growth lives in the same batch as the new order version, so a
  // failure rolls back both instead of leaving a confirmed order with a stale
  // collection that cannot be retried.
  statements.push(
    ...collectionGrowthStatements(
      db,
      storeId,
      current,
      collection,
      edit.total
    )
  );

  // D1 batches cannot abort on a 0-row update, so the transition is claimed
  // with a compare-and-swap before the materialization batch. Only the CAS
  // winner can write the new version or the outbox event; a concurrent
  // cancel/confirm sees "not requested" and fails before writing.
  const now = new Date();
  const [claimed] = await db
    .update(orderChange)
    .set({ status: "confirmed", confirmedAt: now })
    .where(
      and(
        eq(orderChange.storeId, storeId),
        eq(orderChange.id, changeId),
        eq(orderChange.status, "requested"),
        eq(orderChange.version, current.version)
      )
    )
    .returning({ id: orderChange.id });

  if (!claimed) {
    throw new CommerceError(
      "conflict",
      "Order changed since the edit was created"
    );
  }

  // Re-check after the claim: another change may have bumped the order
  // version, canceled the order, or a staged cart action may have landed
  // between the read above and the claim.
  let claimedOrder: OrderDTO;
  let cartSnapshot: { updatedAt: Date } | undefined;
  try {
    claimedOrder = await getOrderById(db, storeId, current.id);
    [cartSnapshot] = await db
      .select({ updatedAt: cartTable.updatedAt })
      .from(cartTable)
      .where(
        and(
          eq(cartTable.storeId, storeId),
          eq(cartTable.id, changeRow.cartId)
        )
      )
      .limit(1);
  } catch (error) {
    await revertConfirmedClaim(db, storeId, changeId);
    throw error;
  }
  if (
    claimedOrder.version !== input.expectedVersion ||
    claimedOrder.status === "draft" ||
    claimedOrder.status === "canceled" ||
    claimedOrder.status === "archived"
  ) {
    await revertConfirmedClaim(db, storeId, changeId);
    throw new CommerceError(
      "conflict",
      "Order changed since the edit was created"
    );
  }
  if (
    !cartSnapshot ||
    cartSnapshot.updatedAt.getTime() !== new Date(edit.updatedAt).getTime()
  ) {
    await revertConfirmedClaim(db, storeId, changeId);
    throw new CommerceError(
      "conflict",
      "Order edit changed since it was read"
    );
  }

  const cartAddressIds = [
    edit.shippingAddress?.id,
    edit.billingAddress?.id,
  ].filter((id): id is string => Boolean(id));
  if (cartAddressIds.length > 0) {
    statements.push(
      db
        .delete(cartAddress)
        .where(
          and(
            eq(cartAddress.storeId, storeId),
            inArray(cartAddress.id, cartAddressIds)
          )
        )
    );
  }

  statements.push(
    db
      .update(order)
      .set({
        version: nextVersion,
        paymentStatus: resolveInitialPaymentStatus(collection, edit.total),
        email: nextEmail,
        shippingAddressId,
        billingAddressId,
        updatedAt: now,
      })
      .where(
        and(
          eq(order.storeId, storeId),
          eq(order.id, current.id),
          eq(order.version, current.version),
          inArray(order.status, ["pending", "completed"])
        )
      ),
    db
      .update(orderChange)
      .set({ version: nextVersion })
      .where(
        and(
          eq(orderChange.storeId, storeId),
          eq(orderChange.id, changeId),
          eq(orderChange.status, "confirmed")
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
        old_totals: oldTotals as unknown as Metadata,
        new_totals: nextTotals as unknown as Metadata,
        difference_due: differenceDue,
        actions: actionRows.map((action) => ({
          id: action.id,
          action: action.action,
          reference: action.reference,
          reference_id: action.referenceId,
          amount: action.amount,
          details: action.details ?? null,
        })),
      },
    })
  );

  if (current.customerId) {
    // Materialized stats follow the confirmed version: only the total delta
    // differs, and the statement is a no-op for non-default currencies.
    statements.push(
      buildCustomerStatsTotalAdjustmentStatement(db, {
        storeId,
        orderId: current.id,
        delta: edit.total - current.total,
        // The order UPDATE in this batch bumps the version; a stale or
        // non-countable order must not move the stats.
        expectedVersion: nextVersion,
      })
    );
  }

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    // The batch is atomic, so nothing was written; release the claim so the
    // edit can be retried (or canceled) instead of being stuck confirmed.
    // A failed revert must not hide the materialization error.
    try {
      await revertConfirmedClaim(db, storeId, changeId);
    } catch {
      // Best effort.
    }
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

  const finalOrder = await getOrderById(db, storeId, current.id);
  if (
    finalOrder.version !== nextVersion ||
    (finalOrder.status !== "pending" &&
      finalOrder.status !== "completed")
  ) {
    throw new CommerceError(
      "conflict",
      "Order changed since the edit was created"
    );
  }
  return finalOrder;
}

// ---------------------------------------------------------------------------
// new-version materialization
// ---------------------------------------------------------------------------

/**
 * Builds the statements for the next version. Lines removed by the edit stay
 * as zero-quantity `order_line_item` / `order_item` rows: keeping the line id
 * preserves links from returns, claims, fulfillments and reservations and lets
 * the order DTO expose the line as removed instead of silently dropping it.
 */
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
      totals: pickTotals(edit, differenceDue, current.giftCardTotal),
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

  // Existing rows only cover the unfulfilled remainder (fulfillment consumes
  // reservation rows). Reduce by the ordered-unit delta, not by the full new
  // quantity, so a partially fulfilled line keeps the right reservation:
  // 5 ordered with 2 fulfilled reserves 3; reducing to 3 must reserve 1.
  const orderedDelta = Math.max(0, item.quantity - targetQuantity);

  for (const [inventoryItemId, group] of byInventoryItem) {
    const required = requiredByInventoryItem.get(inventoryItemId) ?? 1;
    const existing = group.reduce(
      (sum, row) => sum + row.quantity,
      0
    );
    let remaining = Math.max(0, existing - orderedDelta * required);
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

  // A missing cart address means the edit did not touch that side (the cart
  // is seeded from the order). Keep the current order address id instead of
  // clearing it; there is no address-clear action in the edit contract.
  if (!next) {
    return current?.id ?? null;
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

/**
 * Builds the next order-version totals from the edit cart. Edit carts are
 * seeded from order lines only: the gift-card tenders already settled on the
 * order's collection do not exist on the hidden cart, so the order's own
 * gift-card total must be carried forward explicitly.
 */
function totalsFromOrderDTO(orderDto: OrderDTO): OrderTotalsDTO {
  return {
    itemTotal: orderDto.itemTotal,
    itemSubtotal: orderDto.itemSubtotal,
    itemTaxTotal: orderDto.itemTaxTotal,
    originalItemTotal: orderDto.originalItemTotal,
    originalItemSubtotal: orderDto.originalItemSubtotal,
    originalItemTaxTotal: orderDto.originalItemTaxTotal,
    shippingTotal: orderDto.shippingTotal,
    shippingSubtotal: orderDto.shippingSubtotal,
    shippingTaxTotal: orderDto.shippingTaxTotal,
    originalShippingTotal: orderDto.originalShippingTotal,
    originalShippingSubtotal: orderDto.originalShippingSubtotal,
    originalShippingTaxTotal: orderDto.originalShippingTaxTotal,
    discountTotal: orderDto.discountTotal,
    discountTaxTotal: orderDto.discountTaxTotal,
    giftCardTotal: orderDto.giftCardTotal,
    giftCardTaxTotal: orderDto.giftCardTaxTotal,
    total: orderDto.total,
    subtotal: orderDto.subtotal,
    taxTotal: orderDto.taxTotal,
    ...(orderDto.differenceDue !== undefined
      ? { differenceDue: orderDto.differenceDue }
      : {}),
  };
}

function pickTotals(
  cart: CartDTO,
  differenceDue: number,
  giftCardTotal?: number
): OrderTotalsDTO {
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
    giftCardTotal: giftCardTotal ?? cart.giftCardTotal,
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
    // Existing order lines are price snapshots. Locking them stops quantity
    // edits and same-variant adds from repricing the units against the live
    // price list (and from merging into the locked line).
    isCustomPrice: true,
    compareAtUnitPrice: item.compareAtUnitPrice,
    unitPrice: item.unitPrice,
    metadata: {
      orderLineItemId: item.id,
      seedQuantity: item.quantity,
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

function cartAddressValuesFromOrderAddress(
  address: OrderAddressDTO,
  id: string,
  storeId: string,
  customerId: string | null
) {
  return {
    id,
    storeId,
    customerId: address.customerId ?? customerId,
    company: address.company,
    firstName: address.firstName,
    lastName: address.lastName,
    address1: address.address1,
    address2: address.address2,
    city: address.city,
    countryCode: address.countryCode,
    province: address.province,
    postalCode: address.postalCode,
    phone: address.phone,
    metadata: address.metadata,
  };
}

/**
 * Promotion usage in an order/edit snapshot, derived from its materialized
 * adjustments. Amounts are positive discount totals per promotion. Edit-cart
 * adjustments already include seed-scaled discounts, so this reflects the
 * effective promotion amount without re-evaluating the promotion.
 */
function cartPromotionAmounts(source: {
  items: { adjustments: { promotionId: string | null; amount: number }[] }[];
  shippingMethods: {
    adjustments: { promotionId: string | null; amount: number }[];
  }[];
}): Map<string, number> {
  const amounts = new Map<string, number>();

  const add = (adjustment: {
    promotionId: string | null;
    amount: number;
  }): void => {
    if (!adjustment.promotionId) return;
    amounts.set(
      adjustment.promotionId,
      (amounts.get(adjustment.promotionId) ?? 0) +
        Math.abs(adjustment.amount)
    );
  };

  for (const item of source.items) {
    for (const adjustment of item.adjustments) add(adjustment);
  }
  for (const method of source.shippingMethods) {
    for (const adjustment of method.adjustments) add(adjustment);
  }

  return amounts;
}

/**
 * Links the order's applied promotions to the edit cart. Existing usage is
 * not incremented again; this only makes recalculation and remove_promotion
 * work on the original discounts. Direct inserts bypass the usage-limit check
 * because the order already consumed those uses.
 */
async function seedOrderPromotionsForEdit(
  db: CommerceDatabase,
  storeId: string,
  current: OrderDTO,
  cartId: string
): Promise<void> {
  const promotionIds = Array.from(cartPromotionAmounts(current).keys());
  if (promotionIds.length === 0) {
    return;
  }

  const rows = await db
    .select({ id: promotion.id })
    .from(promotion)
    .where(
      and(
        eq(promotion.storeId, storeId),
        inArray(promotion.id, promotionIds)
      )
    );

  if (rows.length === 0) {
    return;
  }

  const statements: BatchItem<"sqlite">[] = rows.map((row) =>
    db.insert(cartPromotion).values({
      id: newId(ID_PREFIX.cartPromotion),
      storeId,
      cartId,
      promotionId: row.id,
    })
  );

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }
}

/**
 * Applies the promotion-usage delta of an edit at confirm time: increment for
 * promotions the cart newly applies, decrement for promotions it drops, and
 * adjust campaign spend when the applied amount changes. Unchanged promotions
 * are not touched.
 */
async function buildPromotionUsageDeltaStatements(
  db: CommerceDatabase,
  storeId: string,
  current: OrderDTO,
  edit: CartDTO
): Promise<BatchItem<"sqlite">[]> {
  const before = cartPromotionAmounts(current);
  const after = cartPromotionAmounts(edit);
  const ids = new Set([...before.keys(), ...after.keys()]);
  if (ids.size === 0) {
    return [];
  }

  const promotionRows = await db
    .select()
    .from(promotion)
    .where(
      and(
        eq(promotion.storeId, storeId),
        inArray(promotion.id, [...ids])
      )
    );
  const promotionById = new Map(
    promotionRows.map((row) => [row.id, row])
  );

  const campaignIds = promotionRows
    .map((row) => row.campaignId)
    .filter((id): id is string => Boolean(id));
  const campaignRows =
    campaignIds.length > 0
      ? await db
          .select()
          .from(campaign)
          .where(
            and(
              eq(campaign.storeId, storeId),
              inArray(campaign.id, campaignIds)
            )
          )
      : [];
  const campaignById = new Map(
    campaignRows.map((row) => [row.id, row])
  );

  const statements: BatchItem<"sqlite">[] = [];

  for (const id of ids) {
    const promotionRow = promotionById.get(id);
    if (!promotionRow) {
      continue;
    }

    const beforeAmount = before.get(id);
    const afterAmount = after.get(id);
    const campaignRow = promotionRow.campaignId
      ? campaignById.get(promotionRow.campaignId)
      : null;
    const budgetType = campaignRow?.budgetType ?? null;

    if (beforeAmount === undefined && afterAmount !== undefined) {
      statements.push(
        db
          .update(promotion)
          .set({ used: sql`${promotion.used} + 1` })
          .where(
            and(
              eq(promotion.storeId, storeId),
              eq(promotion.id, id)
            )
          )
      );
      if (campaignRow && budgetType) {
        const increment = budgetType === "spend" ? afterAmount : 1;
        statements.push(
          db
            .update(campaign)
            .set({
              budgetUsed: sql`MAX(0, ${campaign.budgetUsed} + ${increment})`,
            })
            .where(
              and(
                eq(campaign.storeId, storeId),
                eq(campaign.id, campaignRow.id)
              )
            )
        );
      }
      continue;
    }

    if (beforeAmount !== undefined && afterAmount === undefined) {
      statements.push(
        db
          .update(promotion)
          .set({ used: sql`MAX(0, ${promotion.used} - 1)` })
          .where(
            and(
              eq(promotion.storeId, storeId),
              eq(promotion.id, id)
            )
          )
      );
      if (campaignRow && budgetType) {
        const decrement = budgetType === "spend" ? beforeAmount : 1;
        statements.push(
          db
            .update(campaign)
            .set({
              budgetUsed: sql`MAX(0, ${campaign.budgetUsed} - ${decrement})`,
            })
            .where(
              and(
                eq(campaign.storeId, storeId),
                eq(campaign.id, campaignRow.id)
              )
            )
        );
      }
      continue;
    }

    if (
      beforeAmount !== undefined &&
      afterAmount !== undefined &&
      beforeAmount !== afterAmount &&
      campaignRow &&
      budgetType === "spend"
    ) {
      const delta = afterAmount - beforeAmount;
      statements.push(
        db
          .update(campaign)
          .set({
            budgetUsed: sql`MAX(0, ${campaign.budgetUsed} + ${delta})`,
          })
          .where(
            and(
              eq(campaign.storeId, storeId),
              eq(campaign.id, campaignRow.id)
            )
          )
      );
    }
  }

  return statements;
}

async function revertConfirmedClaim(
  db: CommerceDatabase,
  storeId: string,
  changeId: string
): Promise<void> {
  await db
    .update(orderChange)
    .set({ status: "requested", confirmedAt: null })
    .where(
      and(
        eq(orderChange.storeId, storeId),
        eq(orderChange.id, changeId),
        eq(orderChange.status, "confirmed")
      )
    );
}

async function revertCanceledClaim(
  db: CommerceDatabase,
  storeId: string,
  changeId: string
): Promise<void> {
  await db
    .update(orderChange)
    .set({ status: "requested", canceledAt: null })
    .where(
      and(
        eq(orderChange.storeId, storeId),
        eq(orderChange.id, changeId),
        eq(orderChange.status, "canceled")
      )
    );
}

async function hasShippedOrDeliveredFulfillment(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: fulfillment.id })
    .from(fulfillment)
    .where(
      and(
        eq(fulfillment.storeId, storeId),
        eq(fulfillment.orderId, orderId),
        isNull(fulfillment.deletedAt),
        or(
          isNotNull(fulfillment.shippedAt),
          isNotNull(fulfillment.deliveredAt)
        )
      )
    )
    .limit(1);
  return Boolean(row);
}

async function assertNoShippedOrDeliveredFulfillment(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<void> {
  if (await hasShippedOrDeliveredFulfillment(db, storeId, orderId)) {
    throw new CommerceError(
      "conflict",
      "Cannot change shipping after fulfillment has shipped"
    );
  }
}

function hasShippableLines(
  items: { quantity: number; requiresShipping: boolean; isGiftcard: boolean }[]
): boolean {
  return items.some(
    (item) =>
      item.quantity > 0 && item.requiresShipping && !item.isGiftcard
  );
}

function describeShippingChange(
  current: OrderDTO,
  edit: CartDTO
): { changed: boolean; removed: boolean } {
  const currentById = new Map(
    current.shippingMethods.map((method) => [method.id, method])
  );
  const targeted = new Set<string>();
  let changed = false;

  for (const method of edit.shippingMethods) {
    const seededId = orderShippingMethodIdFromMetadata(method.metadata);
    if (!seededId) {
      changed = true;
      continue;
    }
    targeted.add(seededId);
    const existing = currentById.get(seededId);
    if (
      !existing ||
      existing.name !== method.name ||
      existing.amount !== method.amount ||
      existing.isTaxInclusive !== method.isTaxInclusive ||
      existing.shippingOptionId !== method.shippingOptionId
    ) {
      changed = true;
    }
  }

  const removed = current.shippingMethods.some(
    (method) => !targeted.has(method.id)
  );
  return {
    changed:
      changed ||
      removed ||
      targeted.size !== current.shippingMethods.length,
    removed,
  };
}

function orderAddressChanged(
  current: OrderAddressDTO | null,
  next: CartAddressDTO | null
): boolean {
  // A missing cart address means the edit did not touch that side.
  if (!next) {
    return false;
  }
  if (!current) {
    return true;
  }
  return !addressesEqual(current, next);
}

const ACTIVE_PAYMENT_SESSION_STATUSES = [
  "pending",
  "requires_more",
  "pending_authorization",
] as const;

/**
 * A session is sized for the outstanding amount when it is created. Resizing
 * the collection (growth or shrink) leaves that intent pointing at the
 * pre-edit amount, and the active-session unique index would then block the
 * buyer from creating a correctly sized replacement. Cancel the stale rows in
 * the confirm batch so the new order version and the invalidation commit
 * together.
 *
 * Provider-side voiding is intentionally not attempted here: order-edit
 * sessions are not enabled for external providers yet, and a provider call
 * cannot join this atomic batch. If external edit sessions are enabled, the
 * HTTP layer must void the old intent through the provider (tracked
 * limitation).
 */
function cancelStalePaymentSessionStatements(
  db: CommerceDatabase,
  storeId: string,
  collection: typeof paymentCollection.$inferSelect,
  nextAmount: number
): BatchItem<"sqlite">[] {
  const nextRemaining = Math.max(
    nextAmount - collection.authorizedAmount,
    0
  );
  return [
    db
      .update(paymentSession)
      .set({ status: "canceled" })
      .where(
        and(
          eq(paymentSession.storeId, storeId),
          eq(paymentSession.paymentCollectionId, collection.id),
          inArray(paymentSession.status, [
            ...ACTIVE_PAYMENT_SESSION_STATUSES,
          ]),
          ne(paymentSession.amount, nextRemaining)
        )
      ),
  ];
}

/**
 * Collection growth for the new order total. This is written in the confirm
 * batch: a failed growth rolls back the version instead of confirming an order
 * whose collection no longer matches its total.
 */
function collectionGrowthStatements(
  db: CommerceDatabase,
  storeId: string,
  current: OrderDTO,
  collection: typeof paymentCollection.$inferSelect | undefined,
  total: number
): BatchItem<"sqlite">[] {
  if (!collection) {
    if (total <= 0) {
      return [];
    }
    return [
      db.insert(paymentCollection).values({
        id: newId(ID_PREFIX.paymentCollection),
        storeId,
        cartId: current.cartId,
        orderId: current.id,
        currencyCode: current.currencyCode,
        amount: total,
      }),
    ];
  }

  if (
    collection.status === "canceled" ||
    collection.status === "failed"
  ) {
    return [];
  }

  const floor = Math.max(
    collection.authorizedAmount,
    collection.capturedAmount
  );
  // The amount is gross of refunds, matching the manual-payment growth path:
  // a refunded amount that is still uncollected must be part of the target,
  // otherwise the difference session is sized short.
  const nextAmount = Math.max(
    total + collection.refundedAmount,
    floor
  );
  const shouldLinkOrder = collection.orderId !== current.id;
  const shouldResize = nextAmount !== collection.amount;
  if (!shouldLinkOrder && !shouldResize) {
    return [];
  }

  const patch: {
    orderId?: string;
    amount?: number;
    status?: ReturnType<typeof sql>;
  } = {};
  if (shouldLinkOrder) {
    patch.orderId = current.id;
  }
  if (shouldResize) {
    // The floor above keeps the amount at or above authorized/captured, so a
    // shrink only removes headroom the order no longer owes.
    patch.amount = nextAmount;
    patch.status = sql`CASE
      WHEN ${paymentCollection.capturedAmount} >= ${nextAmount} THEN 'completed'
      WHEN ${paymentCollection.capturedAmount} > 0 THEN 'partially_captured'
      WHEN ${paymentCollection.authorizedAmount} >= ${nextAmount} THEN 'authorized'
      WHEN ${paymentCollection.authorizedAmount} > 0 THEN 'partially_authorized'
      ELSE 'not_paid'
    END`;
  }

  const statements: BatchItem<"sqlite">[] = [
    db
      .update(paymentCollection)
      .set(patch)
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.id, collection.id)
        )
      ),
  ];

  if (shouldResize) {
    statements.push(
      ...cancelStalePaymentSessionStatements(
        db,
        storeId,
        collection,
        nextAmount
      )
    );
  }

  return statements;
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
  orderId: string,
  cartId: string
) {
  const [byOrder] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        eq(paymentCollection.orderId, orderId)
      )
    )
    .limit(1);
  if (byOrder) {
    return byOrder;
  }

  const [byCart] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        eq(paymentCollection.cartId, cartId)
      )
    )
    .limit(1);
  return byCart;
}
