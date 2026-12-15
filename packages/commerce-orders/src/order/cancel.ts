import { CommerceError, errorMatchesConstraint, giftCard, giftCardTransaction, ID_PREFIX, newId, paymentCollection, payment, inChunks, capture, refund, paymentSession, chunk, fulfillment as fulfillmentTable, fulfillmentItem, orderItem, inventoryLevel, reservationItem, orderLineItem, orderLineItemAdjustment, orderShippingMethodAdjustment, promotion, campaign, order, outboxEvent } from "@edgecart/commerce-core";
import type { CommerceDatabase, PaymentProviderOptions } from "@edgecart/commerce-core";
import type { OrderPaymentStatus } from "@edgecart/contract";
import type { OrderDTO } from "@edgecart/contract";
import type { Metadata } from "@edgecart/contract";
import { buildCustomerStatsReverseStatement } from "@edgecart/commerce-sales";
import { and, eq, or, inArray, isNull, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { readOrderAllocations } from "./_checkout";
import { getOrderById } from "./reads";

/**
 * How long a claimed-but-unfinalized cancellation may be presumed to be in
 * flight. A claim older than this is treated as a crashed worker and can be
 * resumed: the local side effects are atomic in one batch, so the retry
 * finalizes them exactly once (stats are recomputed, reservations/payment rows
 * are still active until that batch commits).
 */
const CANCEL_FINALIZE_LEASE_MS = 60_000;

const PROVIDER_CANCEL_METADATA_KEY = "edgecartProviderCancel";

/**
 * Stable idempotency identity for voiding one payment authorization as part
 * of an order cancellation attempt. The cancellation attempt is identified by
 * the order's preserved `canceledAt` timestamp, so a crash/lease reclaim
 * sends the same key to the provider. The authorization target keeps keys
 * distinct when an order has multiple authorizations.
 */
function cancelAuthorizationIdempotencyKey(input: {
  storeId: string;
  orderId: string;
  claimAt: Date | null;
  paymentId: string | null;
  sessionId: string | null;
}): string {
  const attempt = input.claimAt ? input.claimAt.getTime() : 0;
  const target = input.paymentId
    ? `payment:${input.paymentId}`
    : `session:${input.sessionId ?? "unknown"}`;
  return `order-cancel:${input.storeId}:${input.orderId}:${attempt}:${target}`;
}

function providerCancelAlreadyCompleted(
  metadata: Metadata | null | undefined
): boolean {
  const value = metadata?.[PROVIDER_CANCEL_METADATA_KEY];
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    value.completed === true
  );
}

function markProviderCancelCompleted(
  metadata: Metadata | null | undefined,
  idempotencyKey: string,
  completedAt: Date
): Metadata {
  return {
    ...(metadata ?? {}),
    [PROVIDER_CANCEL_METADATA_KEY]: {
      completed: true,
      idempotencyKey,
      completedAt: completedAt.getTime(),
    },
  };
}

/**
 * Monotonic fencing token stored in `order.updated_at`. Each claim, reclaim,
 * finalization and rollback takes a strictly newer token, so a stale owner's
 * guards (which match its own token) can neither commit side effects nor roll
 * back another owner's finalized state.
 */
function nextCancelToken(previous?: Date): Date {
  const now = Date.now();
  return new Date(previous ? Math.max(now, previous.getTime() + 1) : now);
}

/**
 * Cancels an unpaid order and releases its inventory reservations in one
 * batch. Completed orders must be returned/refunded instead.
 */
export async function cancelOrderForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  options: PaymentProviderOptions = {}
): Promise<OrderDTO> {
  const orderRow = await getOrderRowForMutation(db, storeId, orderId);

  // A canceled order whose fulfillment was never finalized is a claim from a
  // crashed/failed cancel attempt. Resuming it finalizes the same atomic batch;
  // a fresh claim is still in progress and must not race.
  const resumeCancellation =
    orderRow.status === "canceled" &&
    orderRow.fulfillmentStatus !== "canceled";
  if (orderRow.status === "canceled" && !resumeCancellation) {
    throw new CommerceError("conflict", "Order is already canceled");
  }
  if (orderRow.status === "completed") {
    throw new CommerceError(
      "conflict",
      "Completed orders require a return instead of cancellation"
    );
  }
  if (orderRow.status === "archived") {
    throw new CommerceError("conflict", "Order is archived");
  }
  if (orderRow.status === "draft") {
    // A draft's hidden cart must be removed together with the order row;
    // cancellation would leave the cart orphaned and the draft endpoints
    // would then 404 on the canceled order.
    throw new CommerceError(
      "conflict",
      "Draft orders cannot be canceled; delete the draft with DELETE /orders/drafts/:id"
    );
  }

  const now = new Date();
  let ownerToken: Date;
  let claimAt: Date | null = now;
  const claimState: { rollbackPending: boolean; ownerToken: Date | null } = {
    rollbackPending: false,
    ownerToken: null,
  };

  if (resumeCancellation) {
    // updatedAt tracks the latest claim/lease renewal, so a resume that just
    // took the lease still blocks other attempts even though canceledAt keeps
    // the original cancellation timestamp.
    const leasedAt = orderRow.updatedAt.getTime();
    if (Date.now() - leasedAt < CANCEL_FINALIZE_LEASE_MS) {
      throw new CommerceError(
        "conflict",
        "Order cancellation is already in progress"
      );
    }
    // Renew the lease with a monotonic token and a CAS on the stale row so
    // two concurrent resumes cannot both finalize the side-effect batch.
    const token = nextCancelToken(orderRow.updatedAt);
    const [reclaimed] = await db
      .update(order)
      .set({ updatedAt: token })
      .where(
        and(
          eq(order.id, orderId),
          eq(order.storeId, storeId),
          eq(order.status, "canceled"),
          eq(order.updatedAt, orderRow.updatedAt),
          sql`${order.fulfillmentStatus} <> 'canceled'`,
          orderRow.canceledAt
            ? eq(order.canceledAt, orderRow.canceledAt)
            : isNull(order.canceledAt)
        )
      )
      .returning({ id: order.id });
    if (!reclaimed) {
      throw new CommerceError(
        "conflict",
        "Order cancellation is already in progress"
      );
    }
    ownerToken = token;
    claimAt = orderRow.canceledAt;
  } else {
    // Validate everything deterministic (refund guard, shipped fulfillments,
    // provider configuration) before claiming, so a validation failure never
    // strands the order as canceled.
    await assertCancellationPreconditions(db, storeId, orderRow, options);

    const token = nextCancelToken(orderRow.updatedAt);
    const [claimed] = await db
      .update(order)
      .set({ status: "canceled", canceledAt: now, updatedAt: token })
      .where(
        and(
          eq(order.id, orderId),
          eq(order.storeId, storeId),
          eq(order.status, orderRow.status),
          isNull(order.deletedAt)
        )
      )
      .returning({ id: order.id });
    if (!claimed) {
      throw new CommerceError(
        "conflict",
        "Order was canceled by another request"
      );
    }
    ownerToken = token;
    claimAt = now;
    claimState.rollbackPending = true;
    claimState.ownerToken = ownerToken;
  }

  try {
    await cancelClaimedOrder(
      db,
      storeId,
      orderId,
      orderRow,
      options,
      now,
      ownerToken,
      claimAt
    );
  } catch (error) {
    // Roll back only this owner's still-unfinalized claim. The token and
    // fulfillment-state guards ensure a stale owner cannot undo a reclaim,
    // finalization or another request's claim.
    if (claimState.rollbackPending && claimState.ownerToken) {
      const rollbackToken = nextCancelToken(claimState.ownerToken);
      try {
        await db
          .update(order)
          .set({
            status: orderRow.status,
            canceledAt: orderRow.canceledAt ?? null,
            updatedAt: rollbackToken,
          })
          .where(
            and(
              eq(order.id, orderId),
              eq(order.storeId, storeId),
              eq(order.status, "canceled"),
              claimAt
                ? eq(order.canceledAt, claimAt)
                : isNull(order.canceledAt),
              eq(order.updatedAt, claimState.ownerToken),
              sql`${order.fulfillmentStatus} <> 'canceled'`,
              isNull(order.deletedAt)
            )
          );
      } catch {
        // Preserve the original error.
      }
    }
    if (
      errorMatchesConstraint(error, "gift_card_balance_mismatch") ||
      errorMatchesConstraint(error, "gift_card_balance_negative")
    ) {
      throw new CommerceError(
        "conflict",
        "Purchased gift cards have already been redeemed; spent cards block full refund or cancellation",
        "gift_card_already_redeemed"
      );
    }
    throw error;
  }

  // Deliberately outside the try: the cancellation and its side effects are
  // committed, so a failed read must surface without rolling anything back.
  return await getOrderById(db, storeId, orderId);
}

/**
 * Finalizes a claimed cancellation. The caller already owns the claim token
 * (stored in `order.updated_at`); the first statement of the batch moves the
 * order to `finalToken` and every side-effect statement is fenced on that
 * token, so a stale owner's batch becomes a no-op instead of double-applying.
 */
async function cancelClaimedOrder(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  orderRow: Awaited<ReturnType<typeof getOrderRowForMutation>>,
  options: PaymentProviderOptions,
  now: Date,
  ownerToken: Date,
  claimAt: Date | null
): Promise<void> {
  const statements: BatchItem<"sqlite">[] = [];
  const finalToken = nextCancelToken(ownerToken);
  const finalizeFence = sql`exists (
    select 1 from "order" o
    where o.id = ${orderId}
      and o.store_id = ${storeId}
      and o.status = 'canceled'
      and o.fulfillment_status = 'canceled'
      and o.updated_at = ${finalToken.getTime()}
      and o.deleted_at is null
  )`;
  // Guards local bookkeeping of a provider cancel against a stale owner whose
  // claim was reclaimed while the external call was in flight.
  const providerCancelOwnerFence = sql`exists (
    select 1 from "order" o
    where o.id = ${orderId}
      and o.store_id = ${storeId}
      and o.status = 'canceled'
      and o.fulfillment_status <> 'canceled'
      and o.updated_at = ${ownerToken.getTime()}
      and o.deleted_at is null
  )`;

  // Atomic commit-time guard: abort the cancellation batch when any gift card
  // purchased by this order was consumed (balance different from face value or a
  // redeem/adjust ledger row), closing the race between the route's
  // preflight check and a concurrent redemption. The conditional insert fires
  // the ledger consistency trigger with balance_after = -1 only when a spent
  // card exists; otherwise it inserts nothing and the batch proceeds.
  const giftCardGuardId = newId(ID_PREFIX.giftCardTransaction);
  statements.push(
    db.insert(giftCardTransaction).select(sql`
      SELECT
        ${giftCardGuardId},
        ${storeId},
        (
          SELECT g.id FROM gift_card g
          WHERE g.store_id = ${storeId}
            AND g.order_id = ${orderId}
            AND g.line_item_id IS NOT NULL
            AND g.sequence IS NOT NULL
            AND g.deleted_at IS NULL
            AND (
              g.balance != g.initial_amount
              OR EXISTS (
                SELECT 1 FROM gift_card_transaction t
                WHERE t.store_id = g.store_id
                  AND t.gift_card_id = g.id
                  AND t.type IN ('redeem', 'adjust')
                  AND t.amount != 0
              )
            )
          LIMIT 1
        ),
        ${orderId},
        ${null},
        'disable',
        0,
        -1,
        ${null},
        ${null},
        (unixepoch() * 1000)
      WHERE EXISTS (
        SELECT 1 FROM gift_card g
        WHERE g.store_id = ${storeId}
          AND g.order_id = ${orderId}
          AND g.line_item_id IS NOT NULL
          AND g.sequence IS NOT NULL
          AND g.deleted_at IS NULL
          AND (
            g.balance != g.initial_amount
            OR EXISTS (
              SELECT 1 FROM gift_card_transaction t
              WHERE t.store_id = g.store_id
                AND t.gift_card_id = g.id
                AND t.type IN ('redeem', 'adjust')
                AND t.amount != 0
            )
          )
      )
    `)
  );

  // ------------------------------------------------------------------
  // Payments: captured money must be refunded first; authorize-only money
  // is canceled together with the order.
  // ------------------------------------------------------------------
  const [collection] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        or(
          eq(paymentCollection.orderId, orderId),
          eq(paymentCollection.cartId, orderRow.cartId)
        )
      )
    )
    .limit(1);

  let capturedTotal = 0;
  let refundedTotal = 0;
  let canceledPayments = 0;
  let orderPaymentStatus: OrderPaymentStatus | null = null;

  if (collection) {
    const paymentRows = await db
      .select()
      .from(payment)
      .where(
        and(
          eq(payment.storeId, storeId),
          eq(payment.paymentCollectionId, collection.id)
        )
      );
    const paymentIds = paymentRows.map((row) => row.id);

    const [captures, refunds] = await Promise.all([
      paymentIds.length > 0
        ? inChunks(paymentIds, (part) =>
            db
              .select()
              .from(capture)
              .where(
                and(
                  eq(capture.storeId, storeId),
                  inArray(capture.paymentId, part)
                )
              )
          )
        : Promise.resolve([]),
      paymentIds.length > 0
        ? inChunks(paymentIds, (part) =>
            db
              .select()
              .from(refund)
              .where(
                and(
                  eq(refund.storeId, storeId),
                  inArray(refund.paymentId, part)
                )
              )
          )
        : Promise.resolve([]),
    ]);

    capturedTotal = captures.reduce((sum, row) => sum + row.amount, 0);
    refundedTotal = refunds
      .filter((row) => row.status === "succeeded")
      .reduce((sum, row) => sum + row.amount, 0);

    if (capturedTotal > refundedTotal) {
      throw new CommerceError(
        "conflict",
        "Refund captured payments before canceling the order"
      );
    }

    // Void uncaptured authorizations at the provider before the local rows
    // are canceled. Otherwise funds stay on hold after the order is canceled.
    if (capturedTotal === 0) {
      const sessionRows = await db
        .select()
        .from(paymentSession)
        .where(
          and(
            eq(paymentSession.storeId, storeId),
            eq(paymentSession.paymentCollectionId, collection.id)
          )
        );
      const sessionsWithPayments = new Set(
        paymentRows
          .map((row) => row.paymentSessionId)
          .filter((id): id is string => Boolean(id))
      );

      const authorizations = [
        ...paymentRows
          .filter((row) => !row.canceledAt)
          .map((row) => ({
            providerId: row.providerId,
            paymentId: row.id,
            sessionId: null,
            data: row.data,
            metadata: row.metadata,
          })),
        ...sessionRows
          .filter(
            (row) =>
              !sessionsWithPayments.has(row.id) &&
              ["pending", "requires_more", "pending_authorization"].includes(
                row.status
              )
          )
          .map((row) => ({
            providerId: row.providerId,
            paymentId: null,
            sessionId: row.id,
            data: row.data,
            metadata: row.metadata,
          })),
      ];

      for (const authorization of authorizations) {
        if (authorization.providerId === "manual") {
          continue;
        }
        const idempotencyKey = cancelAuthorizationIdempotencyKey({
          storeId,
          orderId,
          claimAt,
          paymentId: authorization.paymentId,
          sessionId: authorization.sessionId,
        });
        // A previous attempt may have completed the provider void and then
        // crashed before finalizing local state. Skip a repeat provider call.
        if (providerCancelAlreadyCompleted(authorization.metadata)) {
          continue;
        }
        const provider = options.resolveProvider?.(
          authorization.providerId
        );
        if (!provider) {
          throw new CommerceError(
            "invalid_data",
            `Payment provider is not configured: ${authorization.providerId}`
          );
        }
        if (!provider.cancelAuthorization) {
          throw new CommerceError(
            "invalid_data",
            `Payment provider cannot cancel authorizations: ${provider.id}`
          );
        }
        // Do not make provider calls after another owner took over the claim.
        const [stillOwner] = await db
          .select({ id: order.id })
          .from(order)
          .where(
            and(
              eq(order.id, orderId),
              eq(order.storeId, storeId),
              eq(order.status, "canceled"),
              eq(order.updatedAt, ownerToken),
              sql`${order.fulfillmentStatus} <> 'canceled'`
            )
          )
          .limit(1);
        if (!stillOwner) {
          throw new CommerceError(
            "conflict",
            "Order cancellation was taken over by another request"
          );
        }
        await provider.cancelAuthorization({
          storeId,
          collectionId: collection.id,
          paymentId: authorization.paymentId,
          sessionId: authorization.sessionId,
          data: authorization.data,
          idempotencyKey,
          metadata: {
            reason: "order_cancel",
            store_id: storeId,
            order_id: orderId,
            payment_collection_id: collection.id,
            ...(authorization.paymentId
              ? { payment_id: authorization.paymentId }
              : {}),
            ...(authorization.sessionId
              ? { payment_session_id: authorization.sessionId }
              : {}),
            cancellation_epoch: claimAt ? claimAt.getTime() : 0,
          },
        });
        const metadata = markProviderCancelCompleted(
          authorization.metadata,
          idempotencyKey,
          now
        );
        if (authorization.paymentId) {
          await db
            .update(payment)
            .set({ metadata })
            .where(
              and(
                eq(payment.id, authorization.paymentId),
                eq(payment.storeId, storeId),
                providerCancelOwnerFence
              )
            );
        } else if (authorization.sessionId) {
          await db
            .update(paymentSession)
            .set({ metadata })
            .where(
              and(
                eq(paymentSession.id, authorization.sessionId),
                eq(paymentSession.storeId, storeId),
                providerCancelOwnerFence
              )
            );
        }
      }
    }

    const activePaymentIds = paymentRows
      .filter((row) => !row.canceledAt)
      .map((row) => row.id);

    if (capturedTotal === 0) {
      if (activePaymentIds.length > 0) {
        canceledPayments = activePaymentIds.length;
        for (const part of chunk(activePaymentIds)) {
          statements.push(
            db
              .update(payment)
              .set({ canceledAt: now })
              .where(
                and(
                  eq(payment.storeId, storeId),
                  inArray(payment.id, part),
                  finalizeFence
                )
              )
          );
        }
      }
      // Sessions without a payment row still hold a provider authorization,
      // so they are canceled even when no payment row exists yet.
      statements.push(
        db
          .update(paymentSession)
          .set({ status: "canceled" })
          .where(
            and(
              eq(paymentSession.storeId, storeId),
              eq(paymentSession.paymentCollectionId, collection.id),
              inArray(paymentSession.status, [
                "pending",
                "requires_more",
                "pending_authorization",
                "authorized",
              ]),
              finalizeFence
            )
          ),
        db
          .update(paymentCollection)
          .set({ authorizedAmount: 0 })
          .where(
            and(
              eq(paymentCollection.id, collection.id),
              eq(paymentCollection.storeId, storeId),
              finalizeFence
            )
          )
      );
    }

    statements.push(
      db
        .update(paymentCollection)
        .set({ status: "canceled" })
        .where(
          and(
            eq(paymentCollection.id, collection.id),
            eq(paymentCollection.storeId, storeId),
            finalizeFence
          )
        )
    );

    orderPaymentStatus = capturedTotal > 0 ? "refunded" : "canceled";
  }

  // ------------------------------------------------------------------
  // Fulfillments: unshipped fulfillments are canceled and their inventory
  // allocations are returned to stock and reserved again.
  // ------------------------------------------------------------------
  const fulfillmentRows = await db
    .select()
    .from(fulfillmentTable)
    .where(
      and(
        eq(fulfillmentTable.storeId, storeId),
        eq(fulfillmentTable.orderId, orderId),
        isNull(fulfillmentTable.deletedAt),
        isNull(fulfillmentTable.canceledAt)
      )
    );

  if (
    fulfillmentRows.some(
      (row) => row.shippedAt !== null || row.deliveredAt !== null
    )
  ) {
    throw new CommerceError(
      "conflict",
      "Cancel or return shipped fulfillments before canceling the order"
    );
  }

  let restoredAllocations = 0;
  if (fulfillmentRows.length > 0) {
    const fulfillmentIds = fulfillmentRows.map((row) => row.id);
    const [fulfillmentItems, orderItemRows] = await Promise.all([
      inChunks(fulfillmentIds, (part) =>
        db
          .select()
          .from(fulfillmentItem)
          .where(
            and(
              eq(fulfillmentItem.storeId, storeId),
              inArray(fulfillmentItem.fulfillmentId, part)
            )
          )
      ),
      db
        .select()
        .from(orderItem)
        .where(
          and(eq(orderItem.storeId, storeId), eq(orderItem.orderId, orderId))
        ),
    ]);

    const latestByLine = new Map<string, (typeof orderItemRows)[number]>();
    for (const row of orderItemRows) {
      const current = latestByLine.get(row.itemId);
      if (!current || row.version > current.version) {
        latestByLine.set(row.itemId, row);
      }
    }

    for (const fulfillmentRow of fulfillmentRows) {
      const allocations = readOrderAllocations(fulfillmentRow.data);
      for (const allocation of allocations) {
        statements.push(
          db
            .update(inventoryLevel)
            .set({
              stockedQuantity: sql`${inventoryLevel.stockedQuantity} + ${allocation.quantity}`,
            })
            .where(
              and(
                eq(inventoryLevel.storeId, storeId),
                eq(
                  inventoryLevel.inventoryItemId,
                  allocation.inventoryItemId
                ),
                eq(inventoryLevel.locationId, allocation.locationId),
                isNull(inventoryLevel.deletedAt),
                finalizeFence
              )
            )
        );
        restoredAllocations += 1;
      }

      for (const item of fulfillmentItems.filter(
        (entry) => entry.fulfillmentId === fulfillmentRow.id
      )) {
        const current = latestByLine.get(item.itemId);
        if (!current) {
          continue;
        }
        statements.push(
          db
            .update(orderItem)
            .set({
              fulfilledQuantity: sql`CASE
                WHEN ${orderItem.fulfilledQuantity} > ${item.quantity}
                THEN ${orderItem.fulfilledQuantity} - ${item.quantity}
                ELSE 0
              END`,
            })
            .where(and(eq(orderItem.id, current.id), finalizeFence))
        );
      }

      statements.push(
        db
          .update(fulfillmentTable)
          .set({ canceledAt: now })
          .where(
            and(
              eq(fulfillmentTable.id, fulfillmentRow.id),
              finalizeFence
            )
          )
      );
    }
  }

  // ------------------------------------------------------------------
  // Remaining reservations from checkout are released.
  // ------------------------------------------------------------------
  const reservations = await db
    .select({ id: reservationItem.id })
    .from(reservationItem)
    .innerJoin(
      orderLineItem,
      eq(reservationItem.lineItemId, orderLineItem.id)
    )
    .where(
      and(
        eq(reservationItem.storeId, storeId),
        eq(orderLineItem.orderId, orderId),
        isNull(reservationItem.deletedAt)
      )
    );

  for (const reservation of reservations) {
    statements.push(
      db
        .update(reservationItem)
        .set({ deletedAt: now })
        .where(
          and(
            eq(reservationItem.id, reservation.id),
            isNull(reservationItem.deletedAt),
            finalizeFence
          )
        )
    );
  }

  // ------------------------------------------------------------------
  // Promotion usage and campaign budget consumed by this order are returned.
  // ------------------------------------------------------------------
  const [lineAdjustments, methodAdjustments] = await Promise.all([
    db
      .select({
        promotionId: orderLineItemAdjustment.promotionId,
        amount: orderLineItemAdjustment.amount,
      })
      .from(orderLineItemAdjustment)
      .where(
        and(
          eq(orderLineItemAdjustment.storeId, storeId),
          eq(orderLineItemAdjustment.orderId, orderId)
        )
      ),
    db
      .select({
        promotionId: orderShippingMethodAdjustment.promotionId,
        amount: orderShippingMethodAdjustment.amount,
      })
      .from(orderShippingMethodAdjustment)
      .where(
        and(
          eq(orderShippingMethodAdjustment.storeId, storeId),
          eq(orderShippingMethodAdjustment.orderId, orderId)
        )
      ),
  ]);

  const promotionUsage = new Map<string, number>();
  for (const adjustment of [...lineAdjustments, ...methodAdjustments]) {
    if (!adjustment.promotionId) {
      continue;
    }
    promotionUsage.set(
      adjustment.promotionId,
      (promotionUsage.get(adjustment.promotionId) ?? 0) + adjustment.amount
    );
  }

  if (promotionUsage.size > 0) {
    const promotionIds = Array.from(promotionUsage.keys());
    const promotionRows = await inChunks(promotionIds, (part) =>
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

    for (const promotionRow of promotionRows) {
      statements.push(
        db
          .update(promotion)
          .set({
            used: sql`MAX(0, ${promotion.used} - 1)`,
          })
          .where(
            and(
              eq(promotion.id, promotionRow.id),
              eq(promotion.storeId, storeId),
              finalizeFence
            )
          )
      );

      const campaignRow = promotionRow.campaignId
        ? campaignById.get(promotionRow.campaignId)
        : null;
      if (!campaignRow?.budgetType) {
        continue;
      }
      const decrement =
        campaignRow.budgetType === "spend"
          ? (promotionUsage.get(promotionRow.id) ?? 0)
          : 1;
      statements.push(
        db
          .update(campaign)
          .set({
            budgetUsed: sql`MAX(0, ${campaign.budgetUsed} - ${decrement})`,
          })
          .where(
            and(
              eq(campaign.id, campaignRow.id),
              eq(campaign.storeId, storeId),
              finalizeFence
            )
          )
      );
    }
  }

  // Fenced finalization: the first statement moves the order to finalToken
  // (and marks fulfillment canceled) only for the current owner. Every
  // side-effect statement below matches finalizeFence on that token, so a
  // stale owner's batch turns into a no-op instead of double-applying.
  const finalizeOrder = db
    .update(order)
    .set({
      fulfillmentStatus: "canceled",
      ...(orderPaymentStatus ? { paymentStatus: orderPaymentStatus } : {}),
      updatedAt: finalToken,
    })
    .where(
      and(
        eq(order.id, orderId),
        eq(order.storeId, storeId),
        eq(order.status, "canceled"),
        claimAt
          ? eq(order.canceledAt, claimAt)
          : isNull(order.canceledAt),
        eq(order.updatedAt, ownerToken),
        sql`${order.fulfillmentStatus} <> 'canceled'`
      )
    );

  // Deterministic id makes the cancel event idempotent even if two owners
  // race. The INSERT ... SELECT is fenced on the same finalToken as the
  // order update, so a stale owner that lost the claim inserts nothing.
  const eventAt = Date.now();
  statements.push(
    db
      .insert(outboxEvent)
      .select(
        db
          .select({
            id: sql`${"outbox_cancel_" + orderId}`.as("id"),
            storeId: sql`${storeId}`.as("storeId"),
            eventType: sql`${"order.canceled"}`.as("eventType"),
            aggregateType: sql`${"order"}`.as("aggregateType"),
            aggregateId: sql`${orderId}`.as("aggregateId"),
            payload: sql`json_object(
              'order_id', ${orderId},
              'canceled_payments', ${canceledPayments},
              'canceled_fulfillments', ${fulfillmentRows.length},
              'restored_allocations', ${restoredAllocations},
              'released_reservations', ${reservations.length}
            )`.as("payload"),
            status: sql`'pending'`.as("status"),
            attempts: sql`0`.as("attempts"),
            availableAt: sql`${eventAt}`.as("availableAt"),
            processedAt: sql`NULL`.as("processedAt"),
            error: sql`NULL`.as("error"),
            metadata: sql`NULL`.as("metadata"),
            createdAt: sql`${eventAt}`.as("createdAt"),
            updatedAt: sql`${eventAt}`.as("updatedAt"),
          })
          .from(sql`(select 1)`)
          .where(finalizeFence)
      )
      .onConflictDoNothing()
  );

  if (orderRow.customerId) {
    // Recomputes from countable orders after the claim excluded this one, so
    // a repeated or racing cancel cannot subtract the order twice. Fenced on
    // finalToken so a stale owner's batch does not touch the stats row.
    statements.push(
      buildCustomerStatsReverseStatement(db, {
        storeId,
        orderId,
        fence: finalizeFence,
      })
    );
  }

  const results = (await db.batch([finalizeOrder, ...statements])) as Array<{
    meta?: { changes?: number };
  }>;
  // A 0-row finalize means another owner reclaimed the claim (or finalized
  // it) before this batch ran. Every fenced side effect was a no-op; surface
  // the conflict instead of reporting success.
  if (results[0]?.meta?.changes === 0) {
    throw new CommerceError(
      "conflict",
      "Order cancellation was taken over by another request"
    );
  }
}

/**
 * Deterministic pre-claim validation: every error that can be detected from
 * current state (captured-refund guard, shipped fulfillments, missing provider
 * configuration) is raised before the order is claimed canceled, so a failed
 * attempt leaves the order in its pre-cancel state.
 */
async function assertCancellationPreconditions(
  db: CommerceDatabase,
  storeId: string,
  orderRow: Awaited<ReturnType<typeof getOrderRowForMutation>>,
  options: PaymentProviderOptions
): Promise<void> {
  const orderId = orderRow.id;

  const [collection] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        or(
          eq(paymentCollection.orderId, orderId),
          eq(paymentCollection.cartId, orderRow.cartId)
        )
      )
    )
    .limit(1);

  if (collection) {
    const paymentRows = await db
      .select()
      .from(payment)
      .where(
        and(
          eq(payment.storeId, storeId),
          eq(payment.paymentCollectionId, collection.id)
        )
      );
    const paymentIds = paymentRows.map((row) => row.id);
    const [captures, refunds] = await Promise.all([
      paymentIds.length > 0
        ? inChunks(paymentIds, (part) =>
            db
              .select()
              .from(capture)
              .where(
                and(
                  eq(capture.storeId, storeId),
                  inArray(capture.paymentId, part)
                )
              )
          )
        : Promise.resolve([]),
      paymentIds.length > 0
        ? inChunks(paymentIds, (part) =>
            db
              .select()
              .from(refund)
              .where(
                and(
                  eq(refund.storeId, storeId),
                  inArray(refund.paymentId, part)
                )
              )
          )
        : Promise.resolve([]),
    ]);
    const capturedTotal = captures.reduce((sum, row) => sum + row.amount, 0);
    const refundedTotal = refunds
      .filter((row) => row.status === "succeeded")
      .reduce((sum, row) => sum + row.amount, 0);
    if (capturedTotal > refundedTotal) {
      throw new CommerceError(
        "conflict",
        "Refund captured payments before canceling the order"
      );
    }

    if (capturedTotal === 0) {
      const sessionRows = await db
        .select()
        .from(paymentSession)
        .where(
          and(
            eq(paymentSession.storeId, storeId),
            eq(paymentSession.paymentCollectionId, collection.id)
          )
        );
      const sessionsWithPayments = new Set(
        paymentRows
          .map((row) => row.paymentSessionId)
          .filter((id): id is string => Boolean(id))
      );
      const authorizations = [
        ...paymentRows
          .filter((row) => !row.canceledAt)
          .map((row) => ({ providerId: row.providerId })),
        ...sessionRows
          .filter(
            (row) =>
              !sessionsWithPayments.has(row.id) &&
              ["pending", "requires_more", "pending_authorization"].includes(
                row.status
              )
          )
          .map((row) => ({ providerId: row.providerId })),
      ];
      for (const authorization of authorizations) {
        if (authorization.providerId === "manual") {
          continue;
        }
        const provider = options.resolveProvider?.(authorization.providerId);
        if (!provider) {
          throw new CommerceError(
            "invalid_data",
            `Payment provider is not configured: ${authorization.providerId}`
          );
        }
        if (!provider.cancelAuthorization) {
          throw new CommerceError(
            "invalid_data",
            `Payment provider cannot cancel authorizations: ${provider.id}`
          );
        }
      }
    }
  }

  const fulfillmentRows = await db
    .select()
    .from(fulfillmentTable)
    .where(
      and(
        eq(fulfillmentTable.storeId, storeId),
        eq(fulfillmentTable.orderId, orderId),
        isNull(fulfillmentTable.deletedAt),
        isNull(fulfillmentTable.canceledAt)
      )
    );
  if (
    fulfillmentRows.some(
      (row) => row.shippedAt !== null || row.deliveredAt !== null
    )
  ) {
    throw new CommerceError(
      "conflict",
      "Cancel or return shipped fulfillments before canceling the order"
    );
  }
}
export async function getOrderRowForMutation(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
) {
  const [row] = await db
    .select()
    .from(order)
    .where(
      and(
        eq(order.id, orderId),
        eq(order.storeId, storeId),
        isNull(order.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Order not found");
  }

  return row;
}
