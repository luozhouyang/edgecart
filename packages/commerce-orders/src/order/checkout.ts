import { getCartForStore } from "@edgecart/commerce-cart";
import {
  CommerceError,
  idempotencyKey,
  newId,
  ID_PREFIX,
  isUniqueViolation,
  paymentCollection,
  cancelActivePaymentSessionsForAmountChange,
  orderAddress,
  reservationItem,
  errorMatchesConstraint,
} from "@edgecart/commerce-core";
import type { PaymentProviderOptions, CommerceDatabase } from "@edgecart/commerce-core";
import type { CartDTO, OrderDTO } from "@edgecart/contract";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { buildCustomerStatsRecordStatement } from "@edgecart/commerce-sales";
import { eq, and, isNull } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  findIdempotency,
  IDEMPOTENCY_LOCK_MS,
  getOrderByCartId,
  assertPaymentReadyForCheckout,
  planReservations,
  allocateOrderDisplayId,
  newGuestToken,
  resolveInitialPaymentStatus,
  orderAddressValues,
  buildOrderMaterializationStatements,
  buildPromotionUsageStatements,
  assertGiftCardUnitLimits,
} from "./_checkout";
import {
  CHECKOUT_CLAIM_KEY,
  assertCartClaimFinalized,
  buildCartClaimFinalizationStatement,
  claimCart,
  finalizeCartClaimKeepingClosed,
  releaseCartClaim,
  withoutCartClaim,
} from "./_cart-claim";
import type { CartClaimPolicy } from "./_cart-claim";
import { getOrderById } from "./reads";

export interface CompleteCartOptions extends PaymentProviderOptions {
  idempotencyKey?: string;
  requestPath: string;
  requestMethod: string;
  actorId?: string;
  /**
   * Host pricing overlay (plugins). Runs on the computed cart before payment
   * readiness and order creation, so the charged amount always reflects the
   * host-validated totals.
   */
  prepareCart?: (cart: CartDTO) => Promise<CartDTO>;
  /** Fail-closed checkout policy, run after pricing and before any write. */
  validateCheckout?: (input: { cart: CartDTO }) => Promise<void>;
  /**
   * Runs after the order commits, but before the idempotency response is
   * stored. A failure removes the idempotency row so a retry replays the
   * committed order and runs the hook again. The app layer uses it for
   * gift-card issuance, which commerce-orders cannot import directly without
   * creating a package cycle.
   */
  afterCompletion?: (order: OrderDTO) => Promise<void>;
}

export async function completeCartForStore(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  options: CompleteCartOptions
): Promise<OrderDTO> {
  const key = options.idempotencyKey?.trim();
  let idemId: string | null = null;

  if (key) {
    const existing = await findIdempotency(
      db,
      storeId,
      key,
      options.requestPath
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
          requestPath: options.requestPath,
          requestMethod: options.requestMethod,
          lockedAt: new Date(),
        });
        idemId = id;
      } catch (error) {
        if (!isUniqueViolation(error)) {
          throw error;
        }
        const raced = await findIdempotency(
          db,
          storeId,
          key,
          options.requestPath
        );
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
    const result = await performCheckout(
      db,
      storeId,
      cartId,
      options
    );

    await options.afterCompletion?.(result);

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

// ---------------------------------------------------------------------------
// checkout
// ---------------------------------------------------------------------------

/**
 * Checkout claim policy: shares the recoverable claim/close machinery with
 * draft conversion, but writes a distinct metadata field so the two flows can
 * never mistake each other's claim for their own. A completed cart without a
 * claim is never auto-reopened here.
 */
const CHECKOUT_CLAIM_POLICY: CartClaimPolicy = {
  metadataKey: CHECKOUT_CLAIM_KEY,
  tokenPrefix: "cartclaim",
  inProgressMessage: "A checkout for this cart is already in progress",
  completedWithoutClaimMessage: "Cart is already completed",
  changedMessage: "Cart changed during checkout; review and retry",
};

async function performCheckout(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  options: CompleteCartOptions
): Promise<OrderDTO> {
  const initialCart = await getCartForStore(db, storeId, cartId);

  if (initialCart.completedAt) {
    const existing = await getOrderByCartId(db, storeId, cartId);
    if (existing) {
      return existing;
    }
  }

  // Claim and close the cart before taking the order snapshot. Closing the
  // cart through `completed_at` makes every child write conflict from this
  // point on, while the metadata token/TTL makes a crash recoverable. The
  // post-claim re-read below is the only snapshot materialized into the order.
  const claim = await claimCart(
    db,
    storeId,
    initialCart,
    CHECKOUT_CLAIM_POLICY
  );

  let batchCommitted = false;
  try {
    const claimedCart = await getCartForStore(db, storeId, cartId);
    // The claim marker is an internal handshake; keep it out of host hooks and
    // the materialized order metadata.
    let cart = withoutCartClaim(claimedCart, CHECKOUT_CLAIM_KEY);

    if (cart.items.length === 0) {
      throw new CommerceError("invalid_data", "Cannot complete an empty cart");
    }
    assertGiftCardUnitLimits(cart.items);

    if (!cart.email) {
      throw new CommerceError(
        "invalid_data",
        "Cart email is required before checkout"
      );
    }
    // Captured before the pricing overlay so the order records the email the
    // checkout gate actually validated.
    const email = cart.email;

    const requiresShipping = cart.items.some(
      (item) => item.requiresShipping && !item.isGiftcard
    );
    if (requiresShipping && !cart.shippingAddress) {
      throw new CommerceError(
        "invalid_data",
        "Cart shipping address is required before checkout"
      );
    }
    // Medusa parity (v2.23.1): a cart with shippable line items cannot complete
    // without a shipping method. Digital-only carts are exempt.
    if (requiresShipping && cart.shippingMethods.length === 0) {
      throw new CommerceError(
        "invalid_data",
        "A shipping method is required before checkout"
      );
    }

    // Pricing overlay and policy run after structural validation but before
    // payment readiness and every write, so a rejected checkout leaves no
    // reservation, payment-session or order side effects behind.
    if (options.prepareCart) {
      cart = withoutCartClaim(
        await options.prepareCart(cart),
        CHECKOUT_CLAIM_KEY
      );
    }
    // Re-check the post-overlay prices before any write; a pricing plugin must
    // not be able to push a gift-card face value past the limit.
    assertGiftCardUnitLimits(cart.items);
    if (options.validateCheckout) {
      await options.validateCheckout({ cart });
    }

    // Gift-card tenders are settled against the payment collection as soon as
    // they are applied, so a later line/shipping removal or a merchant overlay
    // can leave more tendered than the cart total. Fail closed instead of
    // materializing an order whose amount due is negative.
    if (cart.giftCardTotal > cart.total) {
      throw new CommerceError(
        "conflict",
        "Applied gift cards exceed the cart total; remove a gift card before checkout",
        "gift_card_total_exceeded"
      );
    }

    const [existingCollection] = await db
      .select()
      .from(paymentCollection)
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          eq(paymentCollection.cartId, cartId)
        )
      )
      .limit(1);

    await assertPaymentReadyForCheckout(
      db,
      storeId,
      cart.total,
      existingCollection
    );

    const lineIdByItem = new Map<string, string>();
    for (const item of cart.items) {
      lineIdByItem.set(item.id, newId(ID_PREFIX.orderLineItem));
    }

    const reservationPlans = await planReservations(
      db,
      storeId,
      cart.items,
      lineIdByItem,
      options.actorId
    );

    const displayId = await allocateOrderDisplayId(db, storeId);

    const orderId = newId(ID_PREFIX.order);
    const guestToken = cart.customerId ? null : newGuestToken();

    const initialPaymentStatus = resolveInitialPaymentStatus(
      existingCollection,
      cart.total
    );

    // Align the collection with the amount actually charged. The amount is
    // never reduced below what has already been authorized or captured, and an
    // active provider session for the old amount is voided before the order
    // links the collection.
    let nextCollectionAmount: number | null = null;
    if (existingCollection) {
      const floor = Math.max(
        existingCollection.authorizedAmount,
        existingCollection.capturedAmount
      );
      nextCollectionAmount = Math.max(cart.total, floor);
      if (nextCollectionAmount !== existingCollection.amount) {
        await cancelActivePaymentSessionsForAmountChange(
          db,
          storeId,
          existingCollection,
          nextCollectionAmount,
          options
        );
      }
    }

    const shippingAddressId = cart.shippingAddress
      ? newId(ID_PREFIX.orderAddress)
      : null;
    const billingAddressId = cart.billingAddress
      ? newId(ID_PREFIX.orderAddress)
      : null;

    const statements: BatchItem<"sqlite">[] = [];
    const completionStatementIndex = statements.length;
    statements.push(
      buildCartClaimFinalizationStatement(db, {
        storeId,
        cartId,
        claim,
        cartUpdatedAt: cart.updatedAt,
        metadataKey: CHECKOUT_CLAIM_KEY,
      })
    );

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
      ...buildOrderMaterializationStatements(db, {
        storeId,
        cart,
        orderId,
        cartId,
        displayId,
        guestToken,
        initialPaymentStatus,
        mode: "checkout",
        lineIdByItem,
        email,
        shippingAddressId,
        billingAddressId,
      })
    );

    if (cart.customerId) {
      // The order and its summary are earlier statements in this batch, so the
      // stats row sees the committed totals and currency. Guest carts skip it.
      statements.push(
        buildCustomerStatsRecordStatement(db, { storeId, orderId })
      );
    }

    if (existingCollection) {
      // Link the collection created for the cart to the new order and align its
      // amount with the amount actually charged.
      statements.push(
        db
          .update(paymentCollection)
          .set({
            orderId,
            ...(nextCollectionAmount !== null &&
            nextCollectionAmount !== existingCollection.amount
              ? { amount: nextCollectionAmount }
              : {}),
          })
          .where(
            and(
              eq(paymentCollection.id, existingCollection.id),
              eq(paymentCollection.storeId, storeId),
              isNull(paymentCollection.orderId)
            )
          )
      );
    }

    statements.push(
      buildOutboxEventStatement(db, {
        storeId,
        eventType: "order.created",
        aggregateType: "order",
        aggregateId: orderId,
        payload: {
          order_id: orderId,
          cart_id: cartId,
          display_id: displayId,
          total: cart.total,
          currency_code: cart.currencyCode,
        },
      })
    );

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
          description: `Reservation for order ${orderId}`,
          createdBy: options.actorId ?? null,
        })
      );
    }

    try {
      // D1 batch() is atomic: cart completion, order rows and reservations
      // either all commit or all roll back.
      const [firstStatement, ...restStatements] = statements;
      if (firstStatement) {
        const results = (await db.batch([
          firstStatement,
          ...restStatements,
        ])) as Array<{ meta?: { changes?: number } }>;
        batchCommitted = true;
        if ((results[completionStatementIndex]?.meta?.changes ?? 0) === 0) {
          throw new CommerceError(
            "unexpected_state",
            "Checkout committed but the cart completion guard missed; the cart needs repair"
          );
        }
      }
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await getOrderByCartId(db, storeId, cartId);
        if (existing) {
          // The cart belongs to the order that won; keep it closed but clear
          // this attempt's claim marker.
          await finalizeCartClaimKeepingClosed(db, {
            storeId,
            cartId,
            claim,
            cartUpdatedAt: cart.updatedAt,
            metadataKey: CHECKOUT_CLAIM_KEY,
          });
          return existing;
        }
        throw new CommerceError(
          "duplicate_error",
          "An order already exists for this cart"
        );
      }
      if (errorMatchesConstraint(error, "insufficient_stock")) {
        throw new CommerceError("conflict", "Insufficient stock");
      }
      throw error;
    }

    await assertCartClaimFinalized(
      db,
      storeId,
      cartId,
      CHECKOUT_CLAIM_KEY,
      "Checkout committed but the cart completion guard missed; the cart needs repair"
    );

    const dto = await getOrderById(db, storeId, orderId);
    return guestToken ? { ...dto, guestToken: guestToken } : dto;
  } catch (error) {
    if (!batchCommitted) {
      await releaseCartClaim(
        db,
        storeId,
        cartId,
        claim,
        CHECKOUT_CLAIM_KEY
      );
    }
    throw error;
  }
}
