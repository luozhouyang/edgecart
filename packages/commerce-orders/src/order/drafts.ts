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
  capture,
  cart as cartTable,
  cartAddress,
  idempotencyKey,
  isUniqueViolation,
  newId,
  order,
  orderAddress,
  payment,
  paymentCollection,
  reservationItem,
  salesChannel,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, ListParams } from "@edgecart/commerce-core";
import type {
  AddLineItemInput,
  ApplyPromotionInput,
  CartCustomerInput,
  ConvertDraftOrderInput,
  CreateDraftOrderInput,
  ShippingMethodInput,
  UpdateCartInput,
  UpdateDraftOrderRegionInput,
  UpdateLineItemInput,
} from "@edgecart/api-schemas";
import type { CartDTO, Metadata, OrderDTO } from "@edgecart/contract";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { buildCustomerStatsRecordStatement } from "@edgecart/commerce-sales";
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  IDEMPOTENCY_LOCK_MS,
  allocateOrderDisplayId,
  assertGiftCardUnitLimits,
  buildOrderMaterializationStatements,
  buildPromotionUsageStatements,
  findIdempotency,
  orderAddressValues,
  planReservations,
  resolveInitialPaymentStatus,
} from "./_checkout";
import { getOrderById, listOrdersForStore } from "./reads";
import type { OrderListResult } from "./reads";

/**
 * A draft order is an order row in `draft` status plus the hidden cart that
 * holds its editable contents. The cart is never exposed through the
 * storefront: both the cart and the order carry a `draftOrder` metadata flag
 * and public cart routes reject it (see the storefront cart router).
 */
export interface DraftOrderDTO {
  order: OrderDTO;
  cart: CartDTO;
}

export async function createDraftOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreateDraftOrderInput
): Promise<DraftOrderDTO> {
  const cart = await createCartForStore(
    db,
    storeId,
    await resolveDraftSalesChannelIds(db, storeId, input.salesChannelId),
    {
      regionId: input.regionId,
      currencyCode: input.currencyCode,
      customerId: input.customerId,
      email: input.email,
      locale: input.locale,
      salesChannelId: input.salesChannelId,
      metadata: { draftOrder: true },
    }
  );

  const id = newId(ID_PREFIX.order);
  // The display id is allocated before the insert so the order and the
  // outbox event commit in one batch.
  const displayId = await allocateOrderDisplayId(db, storeId);

  const statements: BatchItem<"sqlite">[] = [
    db.insert(order).values({
      id,
      storeId,
      cartId: cart.id,
      displayId,
      regionId: cart.regionId,
      customerId: cart.customerId,
      salesChannelId: cart.salesChannelId,
      // A draft keeps version 1. The shared materializer's draft branch leaves
      // the version column untouched, so conversion keeps the same version
      // and the version trigger (which fires on UPDATE OF version) stays out
      // of the draft path.
      version: 1,
      status: "draft",
      isDraftOrder: true,
      email: cart.email,
      currencyCode: cart.currencyCode,
      locale: cart.locale,
      metadata: { draftOrder: true },
    }),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "draft_order.created",
      aggregateType: "order",
      aggregateId: id,
      payload: { order_id: id, cart_id: cart.id },
    }),
  ];

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

  return await getDraftOrderForStore(db, storeId, id);
}

export async function getDraftOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string
): Promise<DraftOrderDTO> {
  // `getOrderById` already scopes by store and excludes soft-deleted rows.
  const draft = await getOrderById(db, storeId, draftId);

  // A converted (or otherwise no longer draft) order must not be readable or
  // editable through the draft endpoints.
  if (draft.status !== "draft") {
    throw new CommerceError("not_found", "Draft order not found");
  }

  const cart = await getCartForStore(db, storeId, draft.cartId);
  return { order: draft, cart: withoutConversionClaim(cart) };
}

/**
 * The conversion claim is an internal handshake between concurrent
 * conversions, not draft content. Keep it out of API responses; the generic
 * metadata patch route strips it from caller input as well.
 */
function withoutConversionClaim(cart: CartDTO): CartDTO {
  if (!("conversionClaim" in cart.metadata)) {
    return cart;
  }

  const metadata = { ...cart.metadata };
  delete metadata.conversionClaim;
  return { ...cart, metadata };
}

export async function listDraftOrdersForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams
): Promise<OrderListResult> {
  return await listOrdersForStore(db, storeId, params, {
    status: "draft",
  });
}

/**
 * Deletes a draft's order row, its hidden cart (cascading to the cart lines,
 * adjustments and promotions) and any cart-local addresses in one batch, then
 * writes the deletion event once the batch reports a real delete.
 *
 * Only `draft` orders with no payment collection may be deleted. A collection
 * means money or an authorization may already exist for the cart, so deleting
 * the order would orphan it; the caller must refund or cancel the payment
 * first. References from order changes are cleared by their foreign keys.
 *
 * Every statement is conditional on the draft still being deletable when the
 * batch runs: a conversion that commits between the read and the batch leaves
 * a completed cart (and a non-draft order) behind, so it deletes and emits
 * nothing instead of destroying the converted order's cart. A collection that
 * appears after the pre-check is also caught by the NOT EXISTS guard.
 *
 * `draft_order.deleted` has at-most-once delivery: it is written only after
 * the delete batch reports a real delete, so a crash between the two loses the
 * event but the event is never emitted for a no-op delete.
 */
export async function deleteDraftOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string
): Promise<void> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);

  // A conversion claim closes the cart before its snapshot batch. The order
  // delete is guarded separately from the cart delete, so deleting the order
  // while the cart is closed would orphan the hidden cart (the cart delete
  // requires `completed_at IS NULL`). Refuse while claimed; the claim either
  // completes into an order or expires for a retry.
  if (draft.cart.completedAt) {
    throw new CommerceError(
      "conflict",
      "Draft cart is completed or being converted; retry after conversion or repair the claim"
    );
  }

  const [collection] = await db
    .select({ id: paymentCollection.id })
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        or(
          eq(paymentCollection.cartId, draft.cart.id),
          eq(paymentCollection.orderId, draftId)
        )
      )
    )
    .limit(1);

  if (collection) {
    throw new CommerceError(
      "conflict",
      "Draft order has a payment collection; refund or cancel it before deleting"
    );
  }

  const addressIds = [
    draft.cart.shippingAddress?.id,
    draft.cart.billingAddress?.id,
  ].filter((id): id is string => Boolean(id));

  // The pre-check above is advisory; this guard makes the delete itself
  // refuse when a collection appears between the check and the batch.
  const noCollection = notExists(
    db
      .select({ id: paymentCollection.id })
      .from(paymentCollection)
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          or(
            eq(paymentCollection.cartId, draft.cart.id),
            eq(paymentCollection.orderId, draftId)
          )
        )
      )
  );

  // The order and cart deletes must agree: an order delete that commits after
  // a claim closes the cart would leave the cart orphaned because the cart
  // delete requires an open cart. Re-check the open cart inside the batch.
  const cartIsOpen = exists(
    db
      .select({ id: cartTable.id })
      .from(cartTable)
      .where(
        and(
          eq(cartTable.storeId, storeId),
          eq(cartTable.id, draft.cart.id),
          isNull(cartTable.completedAt)
        )
      )
  );

  const statements: BatchItem<"sqlite">[] = [];

  statements.push(
    db
      .delete(order)
      .where(
        and(
          eq(order.storeId, storeId),
          eq(order.id, draftId),
          eq(order.status, "draft"),
          noCollection,
          cartIsOpen
        )
      )
  );

  if (addressIds.length > 0) {
    statements.push(
      db
        .delete(cartAddress)
        .where(
          and(
            eq(cartAddress.storeId, storeId),
            inArray(cartAddress.id, addressIds),
            cartIsOpen,
            noCollection
          )
        )
    );
  }

  statements.push(
    db
      .delete(cartTable)
      .where(
        and(
          eq(cartTable.storeId, storeId),
          eq(cartTable.id, draft.cart.id),
          isNull(cartTable.completedAt),
          noCollection
        )
      )
  );

  const [firstStatement, ...restStatements] = statements;
  if (!firstStatement) {
    return;
  }

  const [result] = (await db.batch([
    firstStatement,
    ...restStatements,
  ])) as Array<{ meta?: { changes?: number } }>;

  // A conversion that committed after the read leaves a non-draft order, so
  // the order delete matches no row (and the cart/address guards match none
  // either). Nothing was deleted, so no deletion event is emitted.
  if ((result?.meta?.changes ?? 0) === 0) {
    return;
  }

  await db.batch([
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "draft_order.deleted",
      aggregateType: "order",
      aggregateId: draftId,
      payload: { order_id: draftId, cart_id: draft.cart.id },
    }),
  ]);
}

export async function addDraftLineItemForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  input: AddLineItemInput
): Promise<DraftOrderDTO> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  await addLineItemToCart(db, storeId, draft.cart.id, input);
  return await getDraftOrderForStore(db, storeId, draftId);
}

export async function updateDraftLineItemForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  lineId: string,
  input: UpdateLineItemInput
): Promise<DraftOrderDTO> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  await updateCartLineItem(db, storeId, draft.cart.id, lineId, input);
  return await getDraftOrderForStore(db, storeId, draftId);
}

export async function deleteDraftLineItemForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  lineId: string
): Promise<string> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  return await deleteCartLineItem(db, storeId, draft.cart.id, lineId);
}

/**
 * Address, email and metadata edits. The draft's hidden cart owns all of the
 * editable state, so this is a thin, status-checked wrapper around the cart
 * service: pricing, tax and promotion recalculation stay in one place.
 */
export async function updateDraftOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  input: UpdateCartInput
): Promise<DraftOrderDTO> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  const { metadata, ...rest } = input;

  await updateCartForStore(db, storeId, draft.cart.id, {
    ...rest,
    ...(metadata !== undefined
      ? { metadata: sanitizeDraftCartMetadata(metadata) }
      : {}),
  });
  return await getDraftOrderForStore(db, storeId, draftId);
}

/**
 * Draft and order-edit carts are hidden from storefront routes by metadata
 * flags. Metadata patches must never clear those flags, otherwise a caller
 * could un-hide the cart through the generic draft update route.
 */
function sanitizeDraftCartMetadata(metadata: Metadata): Metadata {
  const safe = { ...metadata };
  delete safe.draftOrder;
  delete safe.orderEdit;
  delete safe.conversionClaim;
  return { ...safe, draftOrder: true };
}

export async function updateDraftCustomerForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  input: CartCustomerInput
): Promise<DraftOrderDTO> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  await updateCartForStore(db, storeId, draft.cart.id, {
    customerId: input.customerId,
    email: input.email,
  });
  return await getDraftOrderForStore(db, storeId, draftId);
}

export async function updateDraftRegionForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  input: UpdateDraftOrderRegionInput
): Promise<DraftOrderDTO> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  await updateCartForStore(db, storeId, draft.cart.id, {
    regionId: input.regionId,
  });
  return await getDraftOrderForStore(db, storeId, draftId);
}

export async function addDraftShippingMethodForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  input: Omit<ShippingMethodInput, "isTaxInclusive"> & {
    isTaxInclusive?: boolean;
  }
): Promise<DraftOrderDTO> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  await addCartShippingMethod(db, storeId, draft.cart.id, {
    ...input,
    isTaxInclusive: input.isTaxInclusive ?? false,
  });
  return await getDraftOrderForStore(db, storeId, draftId);
}

export async function deleteDraftShippingMethodForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  methodId: string
): Promise<DraftOrderDTO> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  await deleteCartShippingMethod(db, storeId, draft.cart.id, methodId);
  return await getDraftOrderForStore(db, storeId, draftId);
}

export async function applyDraftPromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  input: ApplyPromotionInput
): Promise<DraftOrderDTO> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  await applyCartPromotion(db, storeId, draft.cart.id, input);
  return await getDraftOrderForStore(db, storeId, draftId);
}

export async function removeDraftPromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  promotionId: string
): Promise<DraftOrderDTO> {
  const draft = await getDraftOrderForStore(db, storeId, draftId);
  await removeCartPromotion(db, storeId, draft.cart.id, promotionId);
  return await getDraftOrderForStore(db, storeId, draftId);
}

// ---------------------------------------------------------------------------
// conversion
// ---------------------------------------------------------------------------

export interface ConvertDraftOrderOptions {
  /** Request path used to scope the idempotency key. */
  requestPath?: string;
  requestMethod?: string;
  /**
   * Optimistic-concurrency guard: the cart `updatedAt` the caller rendered.
   * A header mutation (customer, region, address, ...) after that moment
   * conflicts instead of converting a cart the caller no longer sees.
   */
  expectedCartUpdatedAt?: string | Date;
}

/**
 * Turns a draft into a real order.
 *
 * The whole conversion (order snapshot, addresses, reservations, payment
 * collection, manual payment, cart completion and the outbox event) commits in
 * one D1 batch. Attempts are serialized by a short-lived cart metadata claim
 * that also closes the cart through the cart's `completed_at` mutation gate,
 * so edits started after the claim are rejected. The claim is recoverable
 * after a crash: a stale claim closes the cart with its own timestamp and can
 * be reclaimed after the TTL, and a failed attempt restores `completed_at`.
 * The draft was created by the admin, so no storefront email notification is
 * sent by default.
 */
export async function convertDraftOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  input: ConvertDraftOrderInput,
  options: ConvertDraftOrderOptions = {}
): Promise<OrderDTO> {
  if (input.payment !== "manual" && input.payment !== "pending") {
    throw new CommerceError(
      "invalid_data",
      "payment must be manual or pending"
    );
  }

  const requestPath =
    options.requestPath ?? `/orders/drafts/${draftId}/convert`;
  const requestMethod = options.requestMethod ?? "POST";
  const key = input.idempotencyKey?.trim();
  let idemId: string | null = null;

  if (key) {
    const existing = await findIdempotency(db, storeId, key, requestPath);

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
        .update(idempotencyKey)
        .set({ lockedAt: new Date() })
        .where(eq(idempotencyKey.id, existing.id));
      idemId = existing.id;
    } else {
      const id = newId(ID_PREFIX.idempotencyKey);
      try {
        await db.insert(idempotencyKey).values({
          id,
          storeId,
          key,
          requestPath,
          requestMethod,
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
  }

  try {
    const result = await performDraftConversion(
      db,
      storeId,
      draftId,
      input,
      options
    );

    if (idemId) {
      await db
        .update(idempotencyKey)
        .set({
          responseCode: 200,
          responseBody: JSON.stringify(result),
          lockedAt: null,
        })
        .where(eq(idempotencyKey.id, idemId));
    }

    return result;
  } catch (error) {
    if (idemId) {
      try {
        await db
          .delete(idempotencyKey)
          .where(eq(idempotencyKey.id, idemId));
      } catch {
        // Best effort: allow the caller to retry with the same key.
      }
    }
    throw error;
  }
}

async function performDraftConversion(
  db: CommerceDatabase,
  storeId: string,
  draftId: string,
  input: ConvertDraftOrderInput,
  options: ConvertDraftOrderOptions = {}
): Promise<OrderDTO> {
  // Read the order directly (rather than through the draft lookup) so a
  // converted order reports a conflict instead of masquerading as missing.
  const draft = await getOrderById(db, storeId, draftId);
  if (draft.status !== "draft") {
    throw new CommerceError("conflict", "Order is not a draft");
  }

  let cart = await getCartForStore(db, storeId, draft.cartId);
  assertDraftCartConvertible(cart);
  assertGiftCardUnitLimits(cart.items);

  // Optimistic concurrency: the caller may have rendered an older cart. A
  // header mutation after that read conflicts instead of converting stale
  // customer/address/shipping totals.
  // Both the programmatic option and the HTTP body field are accepted; the
  // route passes the body straight through.
  const expectedCartUpdatedAt =
    options.expectedCartUpdatedAt ?? input.expectedCartUpdatedAt;
  const viewedUpdatedAt = expectedCartUpdatedAt
    ? new Date(expectedCartUpdatedAt)
    : new Date(cart.updatedAt);
  if (
    Number.isNaN(viewedUpdatedAt.getTime()) ||
    new Date(cart.updatedAt).getTime() !== viewedUpdatedAt.getTime()
  ) {
    throw new CommerceError(
      "conflict",
      "Draft cart changed since it was read; review and retry"
    );
  }

  // Claim and close the cart in one guarded update. Closing it restores the
  // wave-2 guarantee that line-item/shipping/promotion edits cannot land
  // after the claim. The claim marker and its timestamp make that closed
  // state recoverable: after the TTL, a retry can atomically clear the stale
  // `completed_at` and take over. A live claim conflicts.
  const claim = await claimDraftCartForConversion(db, storeId, cart);

  try {
    // Re-read after the claim: a line-item mutation does not bump the cart
    // header's updated_at, so the latest lines must be materialized, not the
    // snapshot from before the claim.
    cart = await getCartForStore(db, storeId, draft.cartId);
    assertDraftCartConvertible(cart);
    assertGiftCardUnitLimits(cart.items);
  } catch (error) {
    await releaseDraftCartClaim(db, storeId, cart.id, claim.token);
    throw error;
  }

  let batchCommitted = false;
  try {
    const lineIdByItem = new Map<string, string>();
    for (const item of cart.items) {
      lineIdByItem.set(item.id, newId(ID_PREFIX.orderLineItem));
    }

    const reservationPlans = await planReservations(
      db,
      storeId,
      cart.items,
      lineIdByItem
    );

    const shippingAddressId = cart.shippingAddress
      ? newId(ID_PREFIX.orderAddress)
      : null;
    const billingAddressId = cart.billingAddress
      ? newId(ID_PREFIX.orderAddress)
      : null;

    const statements: BatchItem<"sqlite">[] = [];

    // A draft cart normally has no collection yet. If one exists (for example
    // an admin created it through the payment routes), reuse it and link it to
    // the order instead of violating the cart/order unique indexes.
    const [existingCollection] = await db
      .select()
      .from(paymentCollection)
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.cartId, cart.id)
        )
      )
      .limit(1);

    if (existingCollection) {
      // A captured or terminal collection means the draft already holds money.
      // Reusing it would either double-capture (manual) or report the order as
      // unpaid while funds exist (pending), so settle it through the payment
      // flow first.
      if (
        existingCollection.capturedAmount > 0 ||
        existingCollection.status === "completed" ||
        existingCollection.status === "canceled" ||
        existingCollection.status === "failed"
      ) {
        throw new CommerceError(
          "conflict",
          `Draft payment collection is ${existingCollection.status}; refund or cancel it before converting`
        );
      }
      if (
        input.payment === "manual" &&
        existingCollection.authorizedAmount > 0
      ) {
        // Money already held for the draft must be captured/refunded through
        // the payment flow; recording the full total again would double-charge.
        throw new CommerceError(
          "conflict",
          "Draft already has an authorized payment; capture or cancel it before manual conversion"
        );
      }
    }

    // Pending conversion keeps an existing authorization on the order; only a
    // fresh draft starts unpaid. Manual conversion records the full capture.
    const initialPaymentStatus =
      input.payment === "manual"
        ? "captured"
        : resolveInitialPaymentStatus(existingCollection, cart.total);

    let collectionId: string | null = null;
    if (cart.total > 0) {
      if (existingCollection) {
        collectionId = existingCollection.id;
        const floor = Math.max(
          existingCollection.authorizedAmount,
          existingCollection.capturedAmount
        );
        statements.push(
          db
            .update(paymentCollection)
            .set({
              orderId: draft.id,
              amount: Math.max(cart.total, floor),
            })
            .where(
              and(
                eq(paymentCollection.id, existingCollection.id),
                eq(paymentCollection.storeId, storeId)
              )
            )
        );
      } else {
        collectionId = newId(ID_PREFIX.paymentCollection);
        statements.push(
          db.insert(paymentCollection).values({
            id: collectionId,
            storeId,
            cartId: cart.id,
            orderId: draft.id,
            currencyCode: cart.currencyCode,
            amount: cart.total,
          })
        );
      }
    } else if (existingCollection) {
      // A fully discounted draft needs no collection amount, but an existing
      // collection must still point at the order it now belongs to.
      collectionId = existingCollection.id;
      statements.push(
        db
          .update(paymentCollection)
          .set({ orderId: draft.id })
          .where(
            and(
              eq(paymentCollection.id, existingCollection.id),
              eq(paymentCollection.storeId, storeId)
            )
          )
      );
    }

    if (input.payment === "manual" && collectionId && cart.total > 0) {
      statements.push(
        ...manualPaymentStatements(db, {
          storeId,
          orderId: draft.id,
          collectionId,
          amount: cart.total,
          currencyCode: cart.currencyCode,
        })
      );
    }

    statements.push(
      ...buildOrderMaterializationStatements(db, {
        storeId,
        cart,
        orderId: draft.id,
        displayId: draft.displayId,
        guestToken: null,
        initialPaymentStatus,
        mode: "draft",
        draftFinalStatus: input.payment === "manual" ? "completed" : "pending",
        lineIdByItem,
        noNotification: input.noNotification ?? true,
        shippingAddressId,
        billingAddressId,
      })
    );

    if (cart.customerId) {
      // The materializer above moved the order from draft to pending/completed
      // in this batch, so the converted draft now counts for the customer.
      statements.push(
        buildCustomerStatsRecordStatement(db, {
          storeId,
          orderId: draft.id,
        })
      );
    }

    if (shippingAddressId && cart.shippingAddress) {
      statements.push(
        db.insert(orderAddress).values(
          orderAddressValues(
            shippingAddressId,
            storeId,
            cart.customerId,
            cart.shippingAddress
          )
        )
      );
    }
    if (billingAddressId && cart.billingAddress) {
      statements.push(
        db.insert(orderAddress).values(
          orderAddressValues(
            billingAddressId,
            storeId,
            cart.customerId,
            cart.billingAddress
          )
        )
      );
    }

    statements.push(
      ...(await buildPromotionUsageStatements(db, storeId, cart))
    );

    for (const plan of reservationPlans) {
      statements.push(
        db.insert(reservationItem).values({
          id: plan.id,
          storeId,
          inventoryItemId: plan.inventoryItemId,
          lineItemId: plan.lineItemId,
          locationId: plan.locationId,
          quantity: plan.quantity,
          allowBackorder: plan.allowBackorder,
          description: `Reservation for order ${draft.id}`,
        })
      );
    }

    // Finalize the claim in the same atomic batch as the order snapshot.
    // The claim already closed the cart; this statement only stamps the
    // completion time and removes the marker. It must still match the claim
    // token, the exact `completed_at` the claim wrote and the cart snapshot
    // read after the claim, so a cart that changed behind the service is not
    // reported as cleanly converted. A 0-row update is not observable inside
    // a D1 batch; the post-batch assertion below catches it (the batch is
    // still atomic, but a D1 batch does not abort on a 0-row statement).
    const completionStatementIndex = statements.length;
    statements.push(
      db
        .update(cartTable)
        .set({
          completedAt: new Date(),
          metadata: sql`case
            when ${cartTable.metadata} is null then null
            when json_valid(${cartTable.metadata})
              then json_remove(${cartTable.metadata}, '$.conversionClaim')
            else ${cartTable.metadata}
          end`,
        })
        .where(
          and(
            eq(cartTable.storeId, storeId),
            eq(cartTable.id, cart.id),
            eq(cartTable.completedAt, new Date(claim.at)),
            eq(cartTable.updatedAt, new Date(cart.updatedAt)),
            sql`${draftConversionClaimTokenSql} = ${claim.token}`
          )
        )
    );

    statements.push(
      buildOutboxEventStatement(db, {
        storeId,
        eventType: "order.created",
        aggregateType: "order",
        aggregateId: draft.id,
        payload: {
          order_id: draft.id,
          cart_id: cart.id,
          display_id: draft.displayId,
          total: cart.total,
          currency_code: cart.currencyCode,
        },
      })
    );

    statements.push(
      buildOutboxEventStatement(db, {
        storeId,
        eventType: "draft_order.converted",
        aggregateType: "order",
        aggregateId: draft.id,
        payload: {
          order_id: draft.id,
          cart_id: cart.id,
          display_id: draft.displayId,
          total: cart.total,
          currency_code: cart.currencyCode,
          payment: input.payment,
        },
      })
    );

    try {
      const [firstStatement, ...restStatements] = statements;
      if (firstStatement) {
        const results = (await db.batch([
          firstStatement,
          ...restStatements,
        ])) as Array<{ meta?: { changes?: number } }>;
        batchCommitted = true;

        // The rest of the batch committed, so a missed completion guard must
        // surface instead of returning an order whose cart is still claimed.
        if ((results[completionStatementIndex]?.meta?.changes ?? 0) === 0) {
          throw new CommerceError(
            "unexpected_state",
            "Draft cart completion guard missed; the cart was not closed"
          );
        }
      }

      await assertDraftConversionCompleted(db, storeId, cart.id);
    } catch (error) {
      // A concurrent conversion commits the same version-1 snapshot. The batch
      // is atomic, so this request wrote nothing; return the winning order.
      if (isUniqueViolation(error)) {
        const current = await getOrderById(db, storeId, draftId);
        if (current.status !== "draft") {
          return current;
        }
      }
      throw error;
    }

  } catch (error) {
    // A batch that returned committed the order; keep the cart closed and the
    // claim in place so no edit can corrupt the materialized snapshot. A
    // failed (rolled back) batch is safe to release.
    if (!batchCommitted) {
      await releaseDraftCartClaim(db, storeId, cart.id, claim.token);
    }
    throw error;
  }

  return await getOrderById(db, storeId, draftId);
}

/**
 * The conversion batch is atomic, but D1 does not abort a batch when a guarded
 * UPDATE matches no rows. Re-read the cart after the batch and refuse to
 * report success if the completion statement did not land. The materialized
 * order has already committed at this point (residual D1 limitation), so the
 * closed claim is intentionally left in place: the cart cannot accept edits on
 * top of that order and the inconsistency is visible to an operator instead of
 * being hidden by a success response.
 */
async function assertDraftConversionCompleted(
  db: CommerceDatabase,
  storeId: string,
  cartId: string
): Promise<void> {
  const [row] = await db
    .select({
      completedAt: cartTable.completedAt,
      metadata: cartTable.metadata,
    })
    .from(cartTable)
    .where(and(eq(cartTable.storeId, storeId), eq(cartTable.id, cartId)))
    .limit(1);

  if (
    !row?.completedAt ||
    readDraftConversionClaim(row.metadata) !== null
  ) {
    throw new CommerceError(
      "unexpected_state",
      "Draft conversion committed but the cart completion guard missed; the draft needs repair"
    );
  }
}

/** Structural requirements every draft conversion must satisfy. */
function assertDraftCartConvertible(cart: CartDTO): void {
  if (cart.items.length === 0) {
    throw new CommerceError("invalid_data", "Draft has no items");
  }

  const requiresShipping = cart.items.some(
    (item) => item.requiresShipping && !item.isGiftcard
  );
  if (requiresShipping && cart.shippingMethods.length === 0) {
    throw new CommerceError(
      "invalid_data",
      "A shipping method is required before converting the draft"
    );
  }
  if (requiresShipping && !cart.shippingAddress) {
    throw new CommerceError(
      "invalid_data",
      "A shipping address is required before converting the draft"
    );
  }
}

/**
 * How long a conversion claim is authoritative. A claim older than this was
 * left behind by a crash (or a Worker that died mid-conversion) and may be
 * reclaimed, so a draft never gets stuck behind a dead claim.
 */
const DRAFT_CONVERSION_CLAIM_TTL_MS = 5 * 60 * 1000;

interface DraftConversionClaim {
  /** Epoch milliseconds when the claim was written. */
  at: number;
  /** Opaque owner token scoping a release back to this attempt. */
  token: string;
}

/** Read the conversion claim from cart metadata; malformed claims are stale. */
function readDraftConversionClaim(
  metadata: Metadata | null | undefined
): DraftConversionClaim | null {
  const value = metadata?.conversionClaim;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const { at, token } = value as { at?: unknown; token?: unknown };
  if (
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    typeof token !== "string"
  ) {
    return null;
  }

  return { at, token };
}

/** Cart metadata claim fields, read inside SQL for the guarded updates. */
const draftConversionClaimAtSql = sql`case
  when json_valid(${cartTable.metadata})
    then json_extract(${cartTable.metadata}, '$.conversionClaim.at')
  else null
end`;

const draftConversionClaimTokenSql = sql`case
  when json_valid(${cartTable.metadata})
    then json_extract(${cartTable.metadata}, '$.conversionClaim.token')
  else null
end`;

/**
 * Claims a draft cart for conversion by closing it.
 *
 * The same guarded UPDATE writes `completed_at` and the metadata marker
 * (`conversionClaim: { at, token }`). Closing the cart is what stops
 * line-item, shipping and promotion edits from landing between the claim and
 * the batch; the marker makes that closed state recoverable:
 *
 * - A live claim (younger than the TTL) conflicts.
 * - A stale claim may be reclaimed. The UPDATE replaces the stale
 *   `completed_at` with the new claim timestamp in one atomic write, but only
 *   when the marker is well formed and its timestamp still matches the closed
 *   cart, so an arbitrary completed cart cannot be reopened.
 * - A malformed claim on an open cart is treated as absent; a completed cart
 *   without a marker is the pre-fix wedge and is intentionally not
 *   auto-reclaimed (the branch was unreleased, so no production cart needs a
 *   backfill; a one-off `UPDATE cart SET completed_at = NULL` repairs one).
 *
 * The `updated_at` predicate re-checks the snapshot the caller read, so two
 * converters racing on the same read cannot both win.
 */
async function claimDraftCartForConversion(
  db: CommerceDatabase,
  storeId: string,
  cart: CartDTO
): Promise<DraftConversionClaim> {
  const claimAt = new Date();
  const existing = readDraftConversionClaim(cart.metadata);
  const existingIsLive =
    existing !== null &&
    claimAt.getTime() - existing.at < DRAFT_CONVERSION_CLAIM_TTL_MS;

  if (existingIsLive) {
    throw new CommerceError(
      "conflict",
      "A conversion for this draft is already in progress"
    );
  }

  // A closed cart with no well-formed claim is the wave-2 wedge (or a cart
  // completed outside this service). Do not reopen it automatically.
  if (cart.completedAt && !existing) {
    throw new CommerceError(
      "conflict",
      "Draft cart is already completed without a recoverable conversion claim; repair the cart before retrying"
    );
  }

  const claim: DraftConversionClaim = {
    at: claimAt.getTime(),
    token: newId("cartclaim"),
  };
  const staleBefore = claim.at - DRAFT_CONVERSION_CLAIM_TTL_MS;
  const claimJson = JSON.stringify(claim);

  const [claimed] = await db
    .update(cartTable)
    .set({
      completedAt: claimAt,
      // json_set keeps metadata keys written by other cart operations instead
      // of replacing the whole object from a possibly stale read.
      metadata: sql`json_set(
        case when json_valid(${cartTable.metadata}) then ${cartTable.metadata} else '{}' end,
        '$.conversionClaim',
        json(${claimJson})
      )`,
    })
    .where(
      and(
        eq(cartTable.storeId, storeId),
        eq(cartTable.id, cart.id),
        eq(cartTable.updatedAt, new Date(cart.updatedAt)),
        or(
          // Open cart: absent, stale or malformed claims are claimable.
          and(
            isNull(cartTable.completedAt),
            sql`(
              ${draftConversionClaimAtSql} is null
              or typeof(${draftConversionClaimAtSql}) not in ('integer', 'real')
              or ${draftConversionClaimAtSql} <= ${staleBefore}
            )`
          ),
          // Crashed claim: a well-formed stale marker may reopen its own
          // completed cart in the same statement.
          and(
            isNotNull(cartTable.completedAt),
            sql`(
              typeof(${draftConversionClaimAtSql}) in ('integer', 'real')
              and ${draftConversionClaimAtSql} <= ${staleBefore}
              and typeof(${draftConversionClaimTokenSql}) = 'text'
              and length(${draftConversionClaimTokenSql}) > 0
              and ${cartTable.completedAt} = ${draftConversionClaimAtSql}
            )`
          )
        )
      )
    )
    .returning({ id: cartTable.id });

  if (!claimed) {
    throw new CommerceError(
      "conflict",
      "Draft cart changed while converting; review and retry"
    );
  }

  return claim;
}

/**
 * Best-effort release of the conversion claim when validation or the snapshot
 * batch fails. It restores the open-cart state (`completed_at = NULL` and no
 * marker) and is scoped by the owner token, so a claim taken over after a
 * crash is never cleared by the process that lost it. A claim that was
 * successfully finalized by the batch has already removed the token and is
 * not affected.
 */
async function releaseDraftCartClaim(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  token: string
): Promise<void> {
  try {
    await db
      .update(cartTable)
      .set({
        completedAt: null,
        metadata: sql`json_remove(${cartTable.metadata}, '$.conversionClaim')`,
      })
      .where(
        and(
          eq(cartTable.storeId, storeId),
          eq(cartTable.id, cartId),
          sql`${draftConversionClaimTokenSql} = ${token}`
        )
      );
  } catch {
    // The batch failed either way; a stuck claim expires after the TTL
    // instead of masking the original error.
  }
}

/**
 * Manual payment rows for a draft conversion. The collection was just created
 * (or reused) inside the same batch, so these statements make the collection
 * fully captured and the order paid without a provider call.
 */
function manualPaymentStatements(
  db: CommerceDatabase,
  input: {
    storeId: string;
    orderId: string;
    collectionId: string;
    amount: number;
    currencyCode: string;
  }
): BatchItem<"sqlite">[] {
  const paymentId = newId(ID_PREFIX.payment);
  const captureId = newId(ID_PREFIX.capture);
  const now = new Date();

  return [
    db.insert(payment).values({
      id: paymentId,
      storeId: input.storeId,
      paymentCollectionId: input.collectionId,
      amount: input.amount,
      currencyCode: input.currencyCode,
      providerId: "manual",
      data: {
        provider: "manual",
        authorized: true,
        captured: true,
      },
      metadata: { source: "draft_conversion" },
      capturedAt: now,
    }),
    db.insert(capture).values({
      id: captureId,
      storeId: input.storeId,
      paymentId,
      amount: input.amount,
      reference: captureId,
      metadata: { provider: "manual", source: "draft_conversion" },
    }),
    db
      .update(paymentCollection)
      .set({
        authorizedAmount: input.amount,
        capturedAmount: input.amount,
        status: "completed",
        completedAt: now,
      })
      .where(
        and(
          eq(paymentCollection.id, input.collectionId),
          eq(paymentCollection.storeId, input.storeId)
        )
      ),
    buildOutboxEventStatement(db, {
      storeId: input.storeId,
      eventType: "payment.captured",
      aggregateType: "payment",
      aggregateId: paymentId,
      payload: {
        payment_id: paymentId,
        payment_collection_id: input.collectionId,
        order_id: input.orderId,
        amount: input.amount,
        fully_captured: true,
      },
    }),
  ];
}

/**
 * The sales channel list scopes a cart to channels the admin can see. An
 * explicit channel is still validated by the cart service; without one the
 * draft defaults to the store's first (oldest) channel, matching how a
 * publishable key picks its default channel.
 */
async function resolveDraftSalesChannelIds(
  db: CommerceDatabase,
  storeId: string,
  requestedId: string | undefined
): Promise<string[]> {
  if (requestedId) {
    return [requestedId];
  }

  const [channel] = await db
    .select({ id: salesChannel.id })
    .from(salesChannel)
    .where(
      and(
        eq(salesChannel.storeId, storeId),
        isNull(salesChannel.deletedAt)
      )
    )
    .orderBy(asc(salesChannel.createdAt))
    .limit(1);

  return channel ? [channel.id] : [];
}
