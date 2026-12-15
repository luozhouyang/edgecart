import {
  paymentSession,
  payment,
  capture,
  newId,
  ID_PREFIX,
  paymentCollection,
  order,
  isUniqueViolation,
  toPaymentWebhookEventDTO,
  paymentWebhookEvent,
  CommerceError,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, PaymentWebhookEvent } from "@edgecart/commerce-core";
import type { WebhookPayload } from "@edgecart/contract";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { and, eq, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  readObjectMetadata,
  stringValue,
  getCollectionRow,
  paymentTargetIsTerminal,
  numberValue,
  resolveOrderId,
  orderPaymentStatusSql,
  getOrderTotalForPaymentStatus,
} from "./_shared";
import { processStripeRefundEvent } from "./refunds";
import { finalizePaymentAuthorization } from "./sessions";
import {
  isGiftCardOrderMissingError,
  issueGiftCardsForOrder,
} from "../gift-card/issuance";

async function processStripeAuthorizationEvent(
  db: CommerceDatabase,
  event: PaymentWebhookEvent,
  captured: boolean
): Promise<void> {
  const object = event.data.object;
  const metadata = readObjectMetadata(object);
  const sessionId = stringValue(metadata.payment_session_id);
  const metadataStoreId = stringValue(metadata.store_id);
  const paymentIntentId = stringValue(object.id);

  if (!sessionId) {
    return;
  }

  const [session] = await db
    .select()
    .from(paymentSession)
    .where(
      and(
        eq(paymentSession.id, sessionId),
        ...(metadataStoreId
          ? [eq(paymentSession.storeId, metadataStoreId)]
          : [])
      )
    )
    .limit(1);

  if (!session) {
    return;
  }

  const collection = await getCollectionRow(
    db,
    session.storeId,
    session.paymentCollectionId
  );

  if (
    session.status === "canceled" ||
    session.status === "error" ||
    (await paymentTargetIsTerminal(db, session.storeId, collection))
  ) {
    // A late webhook for a canceled checkout must not recreate a payment.
    return;
  }

  const [existingPayment] = await db
    .select()
    .from(payment)
    .where(eq(payment.paymentSessionId, session.id))
    .limit(1);

  if (existingPayment) {
    if (!captured || existingPayment.capturedAt) {
      return;
    }

    // A provider capture succeeded but the API did not manage to write the
    // capture row (crash between the provider call and D1). Repair it from
    // the webhook, but never duplicate a capture the API already wrote.
    const existingCaptures = await db
      .select({ id: capture.id })
      .from(capture)
      .where(eq(capture.paymentId, existingPayment.id))
      .limit(1);
    if (existingCaptures.length > 0) {
      return;
    }

    const capturedAmount =
      numberValue(object.amount_received) ?? existingPayment.amount;
    const reference =
      stringValue(object.latest_charge) ??
      paymentIntentId ??
      `webhook:${event.id}`;
    const now = new Date();
    const orderId = await resolveOrderId(db, session.storeId, collection);
    const orderTotal = await getOrderTotalForPaymentStatus(
      db,
      session.storeId,
      orderId
    );

    const statements: BatchItem<"sqlite">[] = [
      db.insert(capture).values({
        id: newId(ID_PREFIX.capture),
        storeId: session.storeId,
        paymentId: existingPayment.id,
        amount: capturedAmount,
        reference,
        metadata: { provider: session.providerId, source: "webhook" },
      }),
      db
        .update(paymentCollection)
        .set({
          capturedAmount: sql`COALESCE((
            SELECT SUM(c.amount) FROM capture c
            JOIN payment p ON p.id = c.payment_id
            WHERE p.payment_collection_id = ${collection.id}
          ), 0)`,
          status: sql`CASE
            WHEN COALESCE((
              SELECT SUM(c.amount) FROM capture c
              JOIN payment p ON p.id = c.payment_id
              WHERE p.payment_collection_id = ${collection.id}
            ), 0) >= ${paymentCollection.amount}
            THEN 'completed'
            ELSE 'partially_captured'
          END`,
          completedAt: sql`CASE
            WHEN COALESCE((
              SELECT SUM(c.amount) FROM capture c
              JOIN payment p ON p.id = c.payment_id
              WHERE p.payment_collection_id = ${collection.id}
            ), 0) >= ${paymentCollection.amount}
            THEN ${now.getTime()}
            ELSE ${paymentCollection.completedAt}
          END`,
        })
        .where(
          and(
            eq(paymentCollection.id, collection.id),
            eq(paymentCollection.storeId, session.storeId)
          )
        ),
      db
        .update(payment)
        .set({ capturedAt: now })
        .where(
          and(
            eq(payment.id, existingPayment.id),
            sql`(SELECT COALESCE(SUM(${capture.amount}), 0) FROM ${capture} WHERE ${capture.paymentId} = ${existingPayment.id}) >= ${existingPayment.amount}`
          )
        ),
      buildOutboxEventStatement(db, {
        storeId: session.storeId,
        eventType: "payment.captured",
        aggregateType: "payment",
        aggregateId: existingPayment.id,
        payload: {
          payment_id: existingPayment.id,
          payment_collection_id: collection.id,
          order_id: orderId,
          amount: capturedAmount,
          fully_captured: capturedAmount >= existingPayment.amount,
          source: "webhook",
        },
      }),
    ];

    if (orderId) {
      statements.push(
        db
          .update(order)
          .set({
            status: sql`CASE
              WHEN ${order.status} IN ('canceled', 'archived') THEN ${order.status}
              WHEN (SELECT ${paymentCollection.capturedAmount} >= ${paymentCollection.amount}
                    FROM ${paymentCollection} WHERE ${paymentCollection.id} = ${collection.id})
              THEN 'completed'
              ELSE ${order.status}
            END`,
            paymentStatus: orderPaymentStatusSql(collection.id, orderTotal),
          })
          .where(
            and(
              eq(order.id, orderId),
              eq(order.storeId, session.storeId)
            )
          )
      );
    }

    try {
      const [firstStatement, ...restStatements] = statements;
      if (firstStatement) {
        await db.batch([firstStatement, ...restStatements]);
      }
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
    }
    return;
  }

  try {
    await finalizePaymentAuthorization(db, session.storeId, session, collection, {
      data: {
        payment_intent_id: paymentIntentId,
        provider_status: stringValue(object.status),
      },
      captured,
      captureReference:
        captured
          ? stringValue(object.latest_charge) ?? paymentIntentId
          : null,
      capturedAmount: captured
        ? numberValue(object.amount_received) ?? undefined
        : undefined,
    });
  } catch (error) {
    if (!isUniqueViolation(error)) {
      throw error;
    }
  }
}

export interface PaymentWebhookProcessOptions {
  /** Enables recoverable codes on gift cards issued by the captured order. */
  giftCardEncryptionKey?: string | null;
  /** Rotation predecessors accepted for decrypt/reveal (never used to write). */
  giftCardPreviousEncryptionKeys?: string[] | null;
}

/**
 * Issues gift-card purchase cards after a successful Stripe capture.
 *
 * Runs after the capture batch committed. A failure leaves the webhook event
 * unprocessed, so the provider retries and issuance is replayed; the unique
 * purchase-unit index makes that replay a no-op for units that already have a
 * card.
 */
async function issueGiftCardsForCapturedEvent(
  db: CommerceDatabase,
  event: PaymentWebhookEvent,
  options: PaymentWebhookProcessOptions
): Promise<void> {
  const metadata = readObjectMetadata(event.data.object);
  const sessionId = stringValue(metadata.payment_session_id);
  if (!sessionId) {
    return;
  }

  const [session] = await db
    .select()
    .from(paymentSession)
    .where(eq(paymentSession.id, sessionId))
    .limit(1);
  if (!session) {
    return;
  }

  let collection;
  try {
    collection = await getCollectionRow(
      db,
      session.storeId,
      session.paymentCollectionId
    );
  } catch (error) {
    if (error instanceof CommerceError && error.type === "not_found") {
      return;
    }
    throw error;
  }

  const orderId = await resolveOrderId(db, session.storeId, collection);
  if (!orderId) {
    return;
  }

  try {
    await issueGiftCardsForOrder(db, session.storeId, orderId, {
      encryptionKey: options.giftCardEncryptionKey ?? null,
      previousEncryptionKeys: options.giftCardPreviousEncryptionKeys ?? [],
    });
  } catch (error) {
    if (isGiftCardOrderMissingError(error)) {
      // The order was soft-deleted after payment. There is nothing to issue,
      // and leaving the Stripe event unprocessed would retry forever.
      console.error(
        `[gift-cards] skipping issuance for deleted order ${orderId} (store ${session.storeId}, event ${event.id})`
      );
      return;
    }
    throw error;
  }
}

/**
 * Records a provider webhook event and processes it idempotently. Duplicate
 * deliveries of an already-processed event return immediately; a previously
 * recorded but unprocessed event is retried. Processing failures leave the
 * event unprocessed and rethrow so the provider retries.
 */
export async function handlePaymentWebhookEvent(
  db: CommerceDatabase,
  providerId: string,
  event: PaymentWebhookEvent,
  options: PaymentWebhookProcessOptions = {}
): Promise<{
  event: ReturnType<typeof toPaymentWebhookEventDTO>;
  duplicate: boolean;
  processed: boolean;
}> {
  const id = newId(ID_PREFIX.paymentWebhookEvent);
  let row: typeof paymentWebhookEvent.$inferSelect | undefined;

  try {
    await db.insert(paymentWebhookEvent).values({
      id,
      providerId,
      eventId: event.id,
      type: event.type,
      payload: event.raw,
      processedAt: null,
    });
    const [inserted] = await db
      .select()
      .from(paymentWebhookEvent)
      .where(eq(paymentWebhookEvent.id, id))
      .limit(1);
    row = inserted;
  } catch (error) {
    if (!isUniqueViolation(error)) {
      throw error;
    }
    [row] = await db
      .select()
      .from(paymentWebhookEvent)
      .where(
        and(
          eq(paymentWebhookEvent.providerId, providerId),
          eq(paymentWebhookEvent.eventId, event.id)
        )
      )
      .limit(1);
  }

  if (!row) {
    throw new CommerceError(
      "unknown_error",
      "Failed to record payment webhook event"
    );
  }

  if (row.processedAt) {
    return {
      event: toPaymentWebhookEventDTO(row),
      duplicate: true,
      processed: true,
    };
  }

  if (providerId === "stripe") {
    if (
      event.type === "payment_intent.amount_capturable_updated" ||
      event.type === "payment_intent.succeeded"
    ) {
      await processStripeAuthorizationEvent(
        db,
        event,
        event.type === "payment_intent.succeeded"
      );
      if (event.type === "payment_intent.succeeded") {
        await issueGiftCardsForCapturedEvent(db, event, options);
      }
    } else if (
      event.type === "refund.created" ||
      event.type === "refund.updated" ||
      event.type === "refund.failed"
    ) {
      await processStripeRefundEvent(db, event);
    } else if (event.type === "payment_intent.payment_failed") {
      // A declined attempt is not terminal for the session: Stripe keeps the
      // same PaymentIntent in `requires_payment_method`, and Payment Element
      // retries on that same intent, so the buyer may still succeed. The
      // session stays usable; a real authorization later finalizes it, and an
      // intent Stripe cancels arrives as `payment_intent.canceled`.
    } else if (event.type === "payment_intent.canceled") {
      const metadata = readObjectMetadata(event.data.object);
      const sessionId = stringValue(metadata.payment_session_id);
      if (sessionId) {
        await db
          .update(paymentSession)
          .set({ status: "canceled" })
          .where(eq(paymentSession.id, sessionId));
      }
    }
  }

  const processedAt = new Date();
  try {
    await db
      .update(paymentWebhookEvent)
      .set({
        processedAt,
        type: event.type,
        payload: event.raw,
      })
      .where(eq(paymentWebhookEvent.id, row.id));
  } catch (error) {
    console.error(
      `Failed to mark payment webhook event ${row.id} as processed`,
      error
    );
  }

  const [updated] = await db
    .select()
    .from(paymentWebhookEvent)
    .where(eq(paymentWebhookEvent.id, row.id))
    .limit(1);

  return {
    event: toPaymentWebhookEventDTO(updated ?? row),
    duplicate: false,
    processed: true,
  };
}

export async function recordPaymentWebhookEvent(
  db: CommerceDatabase,
  providerId: string,
  eventId: string,
  type: string | undefined,
  payload: WebhookPayload
): Promise<{ event: ReturnType<typeof toPaymentWebhookEventDTO>; duplicate: boolean }> {
  const id = newId(ID_PREFIX.paymentWebhookEvent);

  try {
    await db.insert(paymentWebhookEvent).values({
      id,
      providerId,
      eventId,
      type: type ?? null,
      payload,
      processedAt: new Date(),
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const [existing] = await db
        .select()
        .from(paymentWebhookEvent)
        .where(
          and(
            eq(paymentWebhookEvent.providerId, providerId),
            eq(paymentWebhookEvent.eventId, eventId)
          )
        )
        .limit(1);
      if (existing) {
        return {
          event: toPaymentWebhookEventDTO(existing),
          duplicate: true,
        };
      }
    }
    throw error;
  }

  const [row] = await db
    .select()
    .from(paymentWebhookEvent)
    .where(eq(paymentWebhookEvent.id, id))
    .limit(1);

  return { event: toPaymentWebhookEventDTO(row!), duplicate: false };
}
