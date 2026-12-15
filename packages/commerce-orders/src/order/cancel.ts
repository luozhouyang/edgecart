import { CommerceError, paymentCollection, payment, inChunks, capture, refund, paymentSession, chunk, fulfillment as fulfillmentTable, fulfillmentItem, orderItem, inventoryLevel, reservationItem, orderLineItem, orderLineItemAdjustment, orderShippingMethodAdjustment, promotion, campaign, order } from "@edgecart/commerce-core";
import type { CommerceDatabase, PaymentProviderOptions } from "@edgecart/commerce-core";
import type { OrderPaymentStatus } from "@edgecart/contract";
import type { OrderDTO } from "@edgecart/contract";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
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
  let claimAt: Date | null = now;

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
    // Renew the lease with a CAS on the stale row so two concurrent resumes
    // cannot both finalize the side-effect batch.
    const [reclaimed] = await db
      .update(order)
      .set({ updatedAt: now })
      .where(
        and(
          eq(order.id, orderId),
          eq(order.storeId, storeId),
          eq(order.status, "canceled"),
          eq(order.updatedAt, orderRow.updatedAt),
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
    claimAt = orderRow.canceledAt;
  }

  // Set while a claimed transition has not committed. The helper clears it
  // right after the batch succeeds, so a post-commit read failure can never
  // roll back an order whose payments, reservations and stats already moved.
  const claimState = { rollbackPending: false };

  try {
    await cancelClaimedOrder(
      db,
      storeId,
      orderId,
      orderRow,
      options,
      now,
      claimAt,
      resumeCancellation,
      claimState
    );
  } catch (error) {
    // Only release a claim this call actually made and has not committed; a
    // losing racer must never revert the winner's transition.
    if (claimState.rollbackPending) {
      try {
        await db
          .update(order)
          .set({
            status: orderRow.status,
            canceledAt: orderRow.canceledAt ?? null,
          })
          .where(
            and(
              eq(order.id, orderId),
              eq(order.storeId, storeId),
              eq(order.status, "canceled"),
              eq(order.canceledAt, now),
              isNull(order.deletedAt)
            )
          );
      } catch {
        // Preserve the original error.
      }
    }
    throw error;
  }

  // Deliberately outside the try: the cancellation and its side effects are
  // committed, so a failed read must surface without rolling anything back.
  return await getOrderById(db, storeId, orderId);
}

/**
 * Applies a cancellation after the status transition is claimed. Kept separate
 * so a failure anywhere in the payment, fulfillment or batch work can release
 * the claim in one place.
 */
async function cancelClaimedOrder(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  orderRow: Awaited<ReturnType<typeof getOrderRowForMutation>>,
  options: PaymentProviderOptions,
  now: Date,
  claimAt: Date | null,
  alreadyClaimed: boolean,
  claimState: { rollbackPending: boolean }
): Promise<void> {
  const statements: BatchItem<"sqlite">[] = [];

  // Claim the transition after the no-side-effect refund guard but before any
  // provider call or local write. A concurrent cancel reads the same
  // pre-cancel row but its CAS matches 0 rows, so only the winner can void
  // payments, release reservations or reverse stats. D1 batches do not abort
  // on 0-row updates, so this cannot be left inside the batch.
  const claimCancellation = async (): Promise<void> => {
    const [claimed] = await db
      .update(order)
      .set({ status: "canceled", canceledAt: now })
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
    claimState.rollbackPending = true;
  };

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

    if (!alreadyClaimed) {
      await claimCancellation();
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
          })),
      ];

      for (const authorization of authorizations) {
        if (authorization.providerId === "manual") {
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
        await provider.cancelAuthorization({
          storeId,
          collectionId: collection.id,
          paymentId: authorization.paymentId,
          sessionId: authorization.sessionId,
          data: authorization.data,
        });
      }
    }

    const activePaymentIds = paymentRows
      .filter((row) => !row.canceledAt)
      .map((row) => row.id);

    if (activePaymentIds.length > 0 && capturedTotal === 0) {
      canceledPayments = activePaymentIds.length;
      for (const part of chunk(activePaymentIds)) {
        statements.push(
          db
            .update(payment)
            .set({ canceledAt: now })
            .where(
              and(
                eq(payment.storeId, storeId),
                inArray(payment.id, part)
              )
            )
        );
      }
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
              ])
            )
          ),
        db
          .update(paymentCollection)
          .set({ authorizedAmount: 0 })
          .where(
            and(
              eq(paymentCollection.id, collection.id),
              eq(paymentCollection.storeId, storeId)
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
            eq(paymentCollection.storeId, storeId)
          )
        )
    );

    orderPaymentStatus = capturedTotal > 0 ? "refunded" : "canceled";
  } else if (!alreadyClaimed) {
    await claimCancellation();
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
                isNull(inventoryLevel.deletedAt)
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
            .where(eq(orderItem.id, current.id))
        );
      }

      statements.push(
        db
          .update(fulfillmentTable)
          .set({ canceledAt: now })
          .where(eq(fulfillmentTable.id, fulfillmentRow.id))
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
        .where(eq(reservationItem.id, reservation.id))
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
              eq(promotion.storeId, storeId)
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
              eq(campaign.storeId, storeId)
            )
          )
      );
    }
  }

  // The CAS claim already wrote status/canceled_at; rewriting them here would
  // trip the canceled->canceled state guard. This statement adds the remaining
  // terminal fields atomically with the side-effect releases.
  statements.push(
    db
      .update(order)
      .set({
        fulfillmentStatus: "canceled",
        ...(orderPaymentStatus ? { paymentStatus: orderPaymentStatus } : {}),
      })
      .where(
        and(
          eq(order.id, orderId),
          eq(order.storeId, storeId),
          eq(order.status, "canceled"),
          ...(claimAt
            ? [eq(order.canceledAt, claimAt)]
            : [isNull(order.canceledAt)])
        )
      ),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "order.canceled",
      aggregateType: "order",
      aggregateId: orderId,
      payload: {
        order_id: orderId,
        canceled_payments: canceledPayments,
        canceled_fulfillments: fulfillmentRows.length,
        restored_allocations: restoredAllocations,
        released_reservations: reservations.length,
      },
    })
  );

  if (orderRow.customerId) {
    // Recomputes from countable orders after the claim excluded this one, so
    // a repeated or racing cancel cannot subtract the order twice.
    statements.push(
      buildCustomerStatsReverseStatement(db, { storeId, orderId })
    );
  }

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

  // The batch committed: the claim is final from here on.
  claimState.rollbackPending = false;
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
