import {
  refund,
  CommerceError,
  capture,
  newId,
  ID_PREFIX,
  paymentCollection,
  order,
  isUniqueViolation,
  orderReturn,
  orderClaim,
  orderExchange,
  payment,
  errorMatchesConstraint,
} from "@edgecart/commerce-core";
import type { PaymentProviderOptions, PaymentCollectionRow, CommerceDatabase, PaymentWebhookEvent } from "@edgecart/commerce-core";
import { buildCustomerStatsRecomputeForOrderStatement } from "@edgecart/commerce-core/customer-stats-sql";
import type { PaymentCollectionDTO, RefundStatus, Metadata, ProviderData } from "@edgecart/contract";
import type { RefundPaymentInput } from "@edgecart/api-schemas";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { and, eq, sql, or } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { assertPurchasedGiftCardsUnusedForOrder } from "../gift-card/issuance";
import {
  buildGiftCardPurchaseUnusedGuardStatement,
  isGiftCardBalanceGuardError,
} from "../gift-card/purchase-guard";
import {
  GIFT_CARD_PAYMENT_PROVIDER_ID,
  refundGiftCardPayment,
} from "../gift-card/redemption";
import {
  getPaymentRow,
  getCollectionRow,
  resolvePaymentProvider,
  resolveOrderId,
  orderPaymentStatusSql,
  getOrderTotalForPaymentStatus,
  stringValue,
  readObjectMetadata,
  numberValue,
} from "./_shared";
import { getPaymentCollectionForStore } from "./sessions";


export interface RefundPaymentOptions extends PaymentProviderOptions {
  /**
   * When true, a local (non-external) full refund batch atomically aborts if
   * any gift cards purchased by the order were already redeemed/adjusted.
   * External provider refunds cannot be rejected after the money moved and
   * rely on the preflight guard plus reconciliation skipping consumed cards.
   */
  guardPurchasedGiftCardsUnused?: boolean;
  /**
   * Extra statements appended to the same atomic D1 batch after the refund row
   * and collection counter. Used by return/claim/exchange refunds to update
   * their bookkeeping in the same transaction as the money movement.
   */
  extraStatements?: (context: {
    refundId: string;
    amount: number;
    nextRefunded: number;
    orderId: string | null;
    collection: PaymentCollectionRow;
  }) => BatchItem<"sqlite">[];
}

export async function refundPaymentForStore(
  db: CommerceDatabase,
  storeId: string,
  paymentId: string,
  input: RefundPaymentInput,
  options: RefundPaymentOptions = {}
): Promise<PaymentCollectionDTO> {
  const paymentRow = await getPaymentRow(db, storeId, paymentId);
  const collection = await getCollectionRow(
    db,
    storeId,
    paymentRow.paymentCollectionId
  );
  const requested = input.amount;
  const requestedKey = input.idempotencyKey ?? null;
  const requestedMetadata = input.metadata ?? null;

  if (requestedKey) {
    const [existingRefund] = await db
      .select()
      .from(refund)
      .where(
        and(
          eq(refund.storeId, storeId),
          eq(refund.paymentId, paymentId),
          eq(refund.idempotencyKey, requestedKey)
        )
      )
      .limit(1);

    if (existingRefund) {
      // Replay only succeeds when the recorded attempt actually moved the
      // funds. A failed/canceled row (for example one recorded by a webhook
      // after the provider returned a non-success status) must not be
      // reported as a completed refund.
      if (existingRefund.status !== "succeeded") {
        throw new CommerceError(
          "conflict",
          `Refund did not succeed at the provider (status: ${existingRefund.status})`
        );
      }
      // Gift-card refunds are local and keyed by intent: a replay must ask
      // for the same amount instead of silently returning a different one.
      if (
        paymentRow.providerId === GIFT_CARD_PAYMENT_PROVIDER_ID &&
        requested !== undefined &&
        existingRefund.amount !== requested
      ) {
        throw new CommerceError(
          "conflict",
          "Idempotency key was already used for a different refund amount",
          "refund_amount_mismatch"
        );
      }
      return await getPaymentCollectionForStore(
        db,
        storeId,
        collection.id
      );
    }
  }

  // Gift cards are an internal tender: there is no provider adapter and no
  // external money movement. The delegate owns the refund row, collection
  // counter, card balance, bookkeeping and outbox event so the generic path
  // below never writes any of them a second time.
  const provider =
    paymentRow.providerId === GIFT_CARD_PAYMENT_PROVIDER_ID
      ? null
      : resolvePaymentProvider(paymentRow.providerId, options);

  // External money movement must be keyed by business intent, never by the
  // amount: two separate same-amount refunds are legitimate and must not be
  // collapsed into one.
  if (provider?.external && !requestedKey) {
    throw new CommerceError(
      "invalid_data",
      "idempotency_key is required for external payment providers"
    );
  }
  const idempotencyKey = requestedKey;

  const captures = await db
    .select()
    .from(capture)
    .where(eq(capture.paymentId, paymentId));
  const refunds = await db
    .select()
    .from(refund)
    .where(eq(refund.paymentId, paymentId));

  const captured = captures.reduce((sum, row) => sum + row.amount, 0);
  // Failed and canceled refunds are audit rows: they no longer consume the
  // refundable balance.
  const refunded = refunds
    .filter((row) => row.status === "succeeded")
    .reduce((sum, row) => sum + row.amount, 0);
  const refundable = captured - refunded;

  if (refundable <= 0) {
    throw new CommerceError("conflict", "Payment has no refundable amount");
  }

  const refundAmount = requested ?? refundable;
  if (refundAmount <= 0 || refundAmount > refundable) {
    throw new CommerceError(
      "invalid_data",
      `amount must be between 1 and ${refundable}`
    );
  }

  if (!provider) {
    const extraStatements = options.extraStatements;
    await refundGiftCardPayment(db, storeId, paymentId, refundAmount, {
      idempotencyKey,
      metadata: requestedMetadata,
      guardPurchasedGiftCardsUnused:
        options.guardPurchasedGiftCardsUnused === true ||
        (refundAmount === refundable && collection.orderId !== null),
      // Gift-card refunds are written by the internal-tender delegate; append
      // the customer-stats recompute after the caller's bookkeeping so the
      // stats still move in the same atomic batch.
      extraStatements: (context) => [
        ...(extraStatements ? extraStatements(context) : []),
        ...(context.orderId
          ? [
              buildCustomerStatsRecomputeForOrderStatement(db, {
                storeId,
                orderId: context.orderId,
              }),
            ]
          : []),
      ],
    });
    return await getPaymentCollectionForStore(db, storeId, collection.id);
  }

  const refundId = newId(ID_PREFIX.refund);

  let reference = refundId;
  let providerMetadata: ProviderData | null = requestedMetadata
    ? { ...requestedMetadata, provider: provider.id }
    : null;

  if (provider.external) {
    if (!provider.refund) {
      throw new CommerceError(
        "invalid_data",
        `Payment provider cannot refund: ${provider.id}`
      );
    }
    const result = await provider.refund({
      storeId,
      collectionId: collection.id,
      paymentId,
      refundId,
      amount: refundAmount,
      currencyCode: paymentRow.currencyCode,
      paymentData: paymentRow.data,
      idempotencyKey: idempotencyKey!,
      metadata: requestedMetadata,
    });

    const providerStatus =
      typeof result.data?.provider_status === "string"
        ? result.data.provider_status
        : null;
    if (providerStatus && providerStatus !== "succeeded") {
      // Pending/failed provider refunds are not recorded locally; a later
      // succeeded webhook finishes the bookkeeping.
      throw new CommerceError(
        "conflict",
        `Refund is not complete at the provider (status: ${providerStatus})`
      );
    }

    reference = result.reference;
    providerMetadata = {
      ...(requestedMetadata ?? {}),
      provider: provider.id,
      ...(result.data ?? {}),
    };
  }

  const nextRefunded = refunded + refundAmount;
  const orderId = await resolveOrderId(db, storeId, collection);
  const orderTotal = await getOrderTotalForPaymentStatus(
    db,
    storeId,
    orderId
  );
  const guardPurchaseCards =
    (options.guardPurchasedGiftCardsUnused === true ||
      (refundAmount === refundable && collection.orderId !== null)) &&
    !provider.external &&
    Boolean(orderId);

  const statements: BatchItem<"sqlite">[] = [
    db.insert(refund).values({
      id: refundId,
      storeId,
      paymentId,
      amount: refundAmount,
      reference,
      idempotencyKey,
      status: "succeeded",
      metadata: providerMetadata,
    }),
    db
      .update(paymentCollection)
      .set({
        refundedAmount: sql`${paymentCollection.refundedAmount} + ${refundAmount}`,
      })
      .where(
        and(
          eq(paymentCollection.id, collection.id),
          eq(paymentCollection.storeId, storeId)
        )
      ),
  ];

  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "payment.refunded",
      aggregateType: "payment",
      aggregateId: paymentId,
      payload: {
        payment_id: paymentId,
        payment_collection_id: collection.id,
        order_id: orderId,
        amount: refundAmount,
        total_refunded: nextRefunded,
      },
    })
  );

  if (orderId) {
    statements.push(
      db
        .update(order)
        .set({
          paymentStatus: orderPaymentStatusSql(collection.id, orderTotal),
        })
        .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
    );
  }

  if (guardPurchaseCards && orderId) {
    statements.push(
      buildGiftCardPurchaseUnusedGuardStatement(db, storeId, orderId)
    );
  }

  if (options.extraStatements) {
    statements.push(
      ...options.extraStatements({
        refundId,
        amount: refundAmount,
        nextRefunded,
        orderId,
        collection,
      })
    );
  }

  if (orderId) {
    // Recompute the buyer's net spend from the updated collection counter
    // inside the same batch as the refund. Recomputing (rather than
    // subtracting) is idempotent for replays and concurrent refunds.
    statements.push(
      buildCustomerStatsRecomputeForOrderStatement(db, { storeId, orderId })
    );
  }

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    // A concurrent request with the same idempotency key (or a webhook that
    // recorded the same provider reference first) won the unique index; its
    // batch, including bookkeeping, is the committed one.
    if (isUniqueViolation(error)) {
      const [replayed] = await db
        .select()
        .from(refund)
        .where(
          and(
            eq(refund.storeId, storeId),
            eq(refund.paymentId, paymentId),
            idempotencyKey
              ? or(
                  eq(refund.idempotencyKey, idempotencyKey),
                  eq(refund.reference, reference)
                )
              : eq(refund.reference, reference)
          )
        )
        .limit(1);
      if (replayed) {
        if (replayed.status !== "succeeded") {
          throw new CommerceError(
            "conflict",
            `Refund did not succeed at the provider (status: ${replayed.status})`
          );
        }
        return await getPaymentCollectionForStore(
          db,
          storeId,
          collection.id
        );
      }
    }
    if (
      guardPurchaseCards &&
      orderId &&
      isGiftCardBalanceGuardError(error)
    ) {
      let guardError: unknown = null;
      try {
        await assertPurchasedGiftCardsUnusedForOrder(db, storeId, orderId);
      } catch (consumedError) {
        guardError = consumedError;
      }
      if (guardError) {
        throw guardError;
      }
      throw new CommerceError(
        "conflict",
        "Gift card balance changed concurrently; retry the operation",
        "gift_card_conflict"
      );
    }
    throw error;
  }

  return await getPaymentCollectionForStore(db, storeId, collection.id);
}

/**
 * Recomputes order-change refund totals from the succeeded refund list. A
 * recompute (rather than an increment/decrement) keeps the bookkeeping
 * correct when the same refund is seen twice, by the API and a webhook, or
 * when a refund later fails and is reversed. Metadata is set by the API
 * before the provider call, so each refund links to exactly one row.
 */
function refundedForEntitySql(
  storeId: string,
  metadataKey: string,
  entityId: string
): SQL {
  return sql`COALESCE((
    SELECT SUM(r.amount) FROM refund r
    WHERE r.store_id = ${storeId}
      AND r.status = 'succeeded'
      AND json_extract(r.metadata, ${"$." + metadataKey}) = ${entityId}
  ), 0)`;
}

function buildRefundBookkeepingStatements(
  db: CommerceDatabase,
  storeId: string,
  metadata: Metadata,
  refundedAt: Date
): BatchItem<"sqlite">[] {
  const statements: BatchItem<"sqlite">[] = [];
  const timestamp = refundedAt.getTime();

  const link = (metadataKey: string) => {
    const entityId = stringValue(metadata[metadataKey]);
    if (!entityId) {
      return null;
    }
    return { entityId, total: refundedForEntitySql(storeId, metadataKey, entityId) };
  };

  const returnLink = link("return_id");
  if (returnLink) {
    // Manual refunds (no `payment_id`) have no refund row, so the stored
    // manual amount is the base; the payment contribution is recomputed.
    const total = sql`${orderReturn.manualRefundAmount} + ${returnLink.total}`;
    statements.push(
      db
        .update(orderReturn)
        .set({
          refundAmount: total,
          refundedAt: sql`CASE WHEN ${total} > 0 THEN COALESCE(${orderReturn.refundedAt}, ${timestamp}) ELSE NULL END`,
        })
        .where(
          and(
            eq(orderReturn.id, returnLink.entityId),
            eq(orderReturn.storeId, storeId)
          )
        )
    );
  }

  const claimLink = link("claim_id");
  if (claimLink) {
    const total = sql`${orderClaim.manualRefundAmount} + ${claimLink.total}`;
    statements.push(
      db
        .update(orderClaim)
        .set({
          refundAmount: total,
          refundedAt: sql`CASE WHEN ${total} > 0 THEN COALESCE(${orderClaim.refundedAt}, ${timestamp}) ELSE NULL END`,
        })
        .where(
          and(
            eq(orderClaim.id, claimLink.entityId),
            eq(orderClaim.storeId, storeId)
          )
        )
    );
  }

  const exchangeLink = link("exchange_id");
  if (exchangeLink) {
    const total = sql`${orderExchange.manualRefundAmount} + ${exchangeLink.total}`;
    statements.push(
      db
        .update(orderExchange)
        .set({
          refundAmount: total,
          refundedAt: sql`CASE WHEN ${total} > 0 THEN COALESCE(${orderExchange.refundedAt}, ${timestamp}) ELSE NULL END`,
        })
        .where(
          and(
            eq(orderExchange.id, exchangeLink.entityId),
            eq(orderExchange.storeId, storeId)
          )
        )
    );
  }

  return statements;
}

/**
 * Provider refund states that change local money movement. Pending and
 * requires_action refunds are left for a later event.
 */
function refundStatusFromProvider(
  providerStatus: string | null
): RefundStatus | null {
  if (!providerStatus || providerStatus === "succeeded") {
    return "succeeded";
  }
  if (providerStatus === "failed" || providerStatus === "canceled") {
    return providerStatus;
  }
  return null;
}

/** Recomputes the collection counter from succeeded refunds only. */
function refreshRefundedAmountStatement(
  db: CommerceDatabase,
  storeId: string,
  collectionId: string
) {
  return db
    .update(paymentCollection)
    .set({
      refundedAmount: sql`COALESCE((
        SELECT SUM(r.amount) FROM refund r
        JOIN payment p ON p.id = r.payment_id
        WHERE p.payment_collection_id = ${collectionId}
          AND r.status = 'succeeded'
      ), 0)`,
    })
    .where(
      and(
        eq(paymentCollection.id, collectionId),
        eq(paymentCollection.storeId, storeId)
      )
    );
}

export async function processStripeRefundEvent(
  db: CommerceDatabase,
  event: PaymentWebhookEvent
): Promise<void> {
  const object = event.data.object;
  const metadata = readObjectMetadata(object);
  const providerRefundId = stringValue(object.id);
  const providerStatus = stringValue(object.status);
  let paymentId = stringValue(metadata.payment_id);
  let storeId = stringValue(metadata.store_id);
  const refundId = stringValue(metadata.refund_id);
  const idempotencyKey = stringValue(metadata.idempotency_key);
  const amount = numberValue(object.amount);
  const status = refundStatusFromProvider(providerStatus);

  if (!providerRefundId || !amount || amount <= 0 || !status) {
    return;
  }

  // Dashboard-created refunds do not inherit PaymentIntent metadata; fall
  // back to the provider intent id stored on the local payment row.
  if (!paymentId || !storeId) {
    const providerIntentId = stringValue(object.payment_intent);
    if (!providerIntentId) {
      return;
    }

    const [paymentByIntent] = await db
      .select()
      .from(payment)
      .where(
        sql`json_extract(${payment.data}, '$.payment_intent_id') = ${providerIntentId}`
      )
      .limit(1);

    if (!paymentByIntent) {
      return;
    }
    paymentId = paymentByIntent.id;
    storeId = paymentByIntent.storeId;
  }

  const [paymentRow] = await db
    .select()
    .from(payment)
    .where(
      and(eq(payment.id, paymentId), eq(payment.storeId, storeId))
    )
    .limit(1);
  if (!paymentRow) {
    return;
  }

  const [existing] = await db
    .select()
    .from(refund)
    .where(
      and(
        eq(refund.storeId, storeId),
        eq(refund.paymentId, paymentId),
        ...(refundId
          ? [eq(refund.id, refundId)]
          : [eq(refund.reference, providerRefundId)])
      )
    )
    .limit(1);

  if (existing?.status === status) {
    return;
  }

  // Stripe does not guarantee webhook ordering: a refund can arrive before
  // the capture it refunds (for example a dashboard capture followed
  // immediately by a dashboard refund). The database trigger rejects an
  // over-refund, but retrying is the right response when the capture is
  // simply not recorded yet; dropping the event would lose the refund
  // permanently.
  if (status === "succeeded") {
    const [captureRows, succeededRefundRows] = await Promise.all([
      db
        .select({ amount: capture.amount })
        .from(capture)
        .where(eq(capture.paymentId, paymentId)),
      db
        .select({ id: refund.id, amount: refund.amount })
        .from(refund)
        .where(
          and(
            eq(refund.paymentId, paymentId),
            eq(refund.status, "succeeded")
          )
        ),
    ]);
    const capturedTotal = captureRows.reduce(
      (sum, row) => sum + row.amount,
      0
    );
    const otherRefunded = succeededRefundRows
      .filter((row) => row.id !== existing?.id)
      .reduce((sum, row) => sum + row.amount, 0);

    if (otherRefunded + amount > capturedTotal) {
      if (amount > capturedTotal) {
        throw new CommerceError(
          "conflict",
          "Captured payment is not recorded yet; retrying refund bookkeeping"
        );
      }
      // Another succeeded refund already consumed the balance; recording
      // this one would corrupt the invariant.
      console.error(
        `Ignoring refund ${providerRefundId}: it exceeds the remaining captured amount`
      );
      return;
    }
  }

  const collection = await getCollectionRow(
    db,
    storeId,
    paymentRow.paymentCollectionId
  );
  const orderId = await resolveOrderId(db, storeId, collection);
  const orderTotal = await getOrderTotalForPaymentStatus(
    db,
    storeId,
    orderId
  );
  const now = new Date();
  const errorText =
    status === "failed"
      ? stringValue(object.failure_reason) ??
        stringValue(object.failure_message) ??
        event.type
      : status === "canceled"
        ? stringValue(object.failure_reason) ?? event.type
        : null;

  // A late failure of an already-recorded refund must reverse the counters
  // and the return/claim/exchange bookkeeping. A late success after a failure
  // restores them. Both paths recompute from the succeeded refund set, so a
  // duplicate delivery cannot decrement or increment twice.
  const localRefundId = existing?.id ?? refundId ?? newId(ID_PREFIX.refund);
  const statements: BatchItem<"sqlite">[] = [];
  if (existing) {
    statements.push(
      db
        .update(refund)
        .set({ status, error: errorText })
        .where(
          and(
            eq(refund.id, existing.id),
            eq(refund.storeId, storeId)
          )
        )
    );
  } else {
    statements.push(
      db.insert(refund).values({
        id: localRefundId,
        storeId,
        paymentId,
        amount,
        reference: providerRefundId,
        idempotencyKey: idempotencyKey ?? null,
        status,
        error: errorText,
        metadata: { ...metadata, provider: "stripe", source: "webhook" },
      })
    );
  }

  statements.push(
    refreshRefundedAmountStatement(db, storeId, collection.id)
  );

  if (orderId) {
    statements.push(
      db
        .update(order)
        .set({
          paymentStatus: orderPaymentStatusSql(collection.id, orderTotal),
        })
        .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
    );
  }

  const bookkeepingMetadata = {
    ...(existing?.metadata ?? {}),
    ...metadata,
  };
  statements.push(
    ...buildRefundBookkeepingStatements(
      db,
      storeId,
      bookkeepingMetadata,
      now
    )
  );

  if (orderId) {
    // Succeeded refunds reduce net spend; a later failed/canceled webhook
    // reverses it. Recomputing from the refreshed counters and manual refund
    // amounts keeps duplicate deliveries and reversals idempotent.
    statements.push(
      buildCustomerStatsRecomputeForOrderStatement(db, { storeId, orderId })
    );
  }

  const previousStatus = existing?.status ?? null;
  const outboxEventType =
    status === "succeeded"
      ? "payment.refunded"
      : previousStatus === "succeeded"
        ? "payment.refund_reversed"
        : "payment.refund_failed";
  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: outboxEventType,
      aggregateType: "payment",
      aggregateId: paymentId,
      payload: {
        refund_id: localRefundId,
        payment_id: paymentId,
        payment_collection_id: collection.id,
        order_id: orderId,
        amount,
        status,
        previous_status: previousStatus,
        source: "webhook",
      },
    })
  );

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    if (!isUniqueViolation(error)) {
      // A late success that would push succeeded refunds past the captured
      // amount is rejected by the database guard. The other refund already
      // consumed the balance, so recording this one would corrupt the
      // invariant; ack the event and leave an audit line instead. Throwing
      // would make the provider retry an event that can never succeed.
      if (errorMatchesConstraint(error, "payment_amount_exceeded")) {
        console.error(
          `Ignoring refund ${providerRefundId} status update: it exceeds the captured amount`
        );
        return;
      }
      throw error;
    }
  }
}
