import { getCartForStore } from "@edgecart/commerce-cart";
import {
  CommerceError,
  idempotencyKey,
  newId,
  ID_PREFIX,
  isUniqueViolation,
  paymentCollection,
  cancelActivePaymentSessionsForAmountChange,
  cart as cartTable,
  orderAddress,
  inChunks,
  promotion,
  campaign,
  reservationItem,
  errorMatchesConstraint,
} from "@edgecart/commerce-core";
import type { PaymentProviderOptions, CommerceDatabase } from "@edgecart/commerce-core";
import type { CartDTO, OrderDTO } from "@edgecart/contract";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { eq, and, isNull, inArray, sql } from "drizzle-orm";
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
} from "./_checkout";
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

async function performCheckout(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  options: CompleteCartOptions
): Promise<OrderDTO> {
  let cart = await getCartForStore(db, storeId, cartId);

  if (cart.completedAt) {
    const existing = await getOrderByCartId(db, storeId, cartId);
    if (existing) {
      return existing;
    }
    throw new CommerceError("conflict", "Cart is already completed");
  }

  if (cart.items.length === 0) {
    throw new CommerceError("invalid_data", "Cannot complete an empty cart");
  }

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
    cart = await options.prepareCart(cart);
  }
  if (options.validateCheckout) {
    await options.validateCheckout({ cart });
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
  const now = new Date();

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

  const statements: BatchItem<"sqlite">[] = [
    db
      .update(cartTable)
      .set({ completedAt: now })
      .where(
        and(
          eq(cartTable.id, cartId),
          eq(cartTable.storeId, storeId),
          isNull(cartTable.completedAt)
        )
      ),
  ];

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

  if (cart.promotions.length > 0) {
    const promotionRows = await inChunks(
      cart.promotions.map((entry) => entry.id),
      (part) =>
        db
          .select()
          .from(promotion)
          .where(
            and(
              eq(promotion.storeId, storeId),
              inArray(promotion.id, part)
            )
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
        ? await inChunks(campaignIds, (part) =>
            db
              .select()
              .from(campaign)
              .where(
                and(
                  eq(campaign.storeId, storeId),
                  inArray(campaign.id, part)
                )
              )
          )
        : [];
    const campaignById = new Map(campaignRows.map((row) => [row.id, row]));

    for (const applied of cart.promotions) {
      const promotionRow = promotionById.get(applied.id);
      if (!promotionRow) {
        continue;
      }

      statements.push(
        db
          .update(promotion)
          .set({ used: sql`${promotion.used} + 1` })
          .where(
            and(
              eq(promotion.id, promotionRow.id),
              eq(promotion.storeId, storeId)
            )
          )
      );

      const campaignRow = promotionRow.campaignId
        ? campaignById.get(promotionRow.campaignId)
        : null;
      if (campaignRow?.budgetType) {
        const increment =
          campaignRow.budgetType === "spend" ? applied.amount : 1;
        statements.push(
          db
            .update(campaign)
            .set({
              budgetUsed: sql`${campaign.budgetUsed} + ${increment}`,
            })
            .where(
              and(
                eq(campaign.id, campaignRow.id),
                eq(campaign.storeId, storeId)
              )
            )
        );
      }
    }
  }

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
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      const existing = await getOrderByCartId(db, storeId, cartId);
      if (existing) {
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

  const dto = await getOrderById(db, storeId, orderId);
  return guestToken ? { ...dto, guestToken: guestToken } : dto;
}
