import {
  capture,
  CommerceError,
  newId,
  ID_PREFIX,
  paymentCollection,
  payment,
  order,
  isUniqueViolation,
  optionalString,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  PaymentProviderOptions,
  PaymentCollectionDTO,
  ProviderData,
} from "@edgecart/commerce-core";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { getOrderById } from "@edgecart/commerce-orders";
import { and, eq, sql, or } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  getPaymentRow,
  getCollectionRow,
  parseAmountInput,
  resolvePaymentProvider,
  paymentTargetIsTerminal,
  resolveOrderId,
  orderPaymentStatusSql,
} from "./_shared";
import type { AmountRequest } from "./_shared";
import { getPaymentCollectionForStore } from "./sessions";

export interface CapturePaymentRequest extends AmountRequest {
  idempotency_key?: string;
}

export async function capturePaymentForStore(
  db: CommerceDatabase,
  storeId: string,
  paymentId: string,
  body: CapturePaymentRequest,
  options: PaymentProviderOptions = {}
): Promise<PaymentCollectionDTO> {
  const paymentRow = await getPaymentRow(db, storeId, paymentId);
  const collection = await getCollectionRow(
    db,
    storeId,
    paymentRow.paymentCollectionId
  );
  const amount = parseAmountInput(body, "amount");
  const requestedKey = parseCaptureIdempotencyKey(body);

  if (requestedKey) {
    const [existingCapture] = await db
      .select()
      .from(capture)
      .where(
        and(
          eq(capture.storeId, storeId),
          eq(capture.paymentId, paymentId),
          eq(capture.idempotencyKey, requestedKey)
        )
      )
      .limit(1);
    if (existingCapture) {
      return await getPaymentCollectionForStore(
        db,
        storeId,
        collection.id
      );
    }
  }

  const provider = resolvePaymentProvider(paymentRow.providerId, options);

  // External providers need a stable key so a crash between the provider call
  // and the D1 write can be retried without capturing twice. Body-derived
  // fallbacks are stable across retries; a genuinely new capture should pass
  // its own key when the amount repeats.
  const idempotencyKey =
    requestedKey ??
    (provider.external ? `capture:${paymentId}:${amount ?? "full"}` : null);

  if (idempotencyKey && idempotencyKey !== requestedKey) {
    const [existingCapture] = await db
      .select()
      .from(capture)
      .where(
        and(
          eq(capture.storeId, storeId),
          eq(capture.paymentId, paymentId),
          eq(capture.idempotencyKey, idempotencyKey)
        )
      )
      .limit(1);
    if (existingCapture) {
      return await getPaymentCollectionForStore(
        db,
        storeId,
        collection.id
      );
    }
  }

  if (await paymentTargetIsTerminal(db, storeId, collection)) {
    throw new CommerceError(
      "conflict",
      `Payment collection is ${collection.status}`
    );
  }

  const captures = await db
    .select()
    .from(capture)
    .where(eq(capture.paymentId, paymentId));
  const capturedSoFar = captures.reduce((sum, row) => sum + row.amount, 0);
  const remaining = paymentRow.amount - capturedSoFar;

  if (remaining <= 0) {
    throw new CommerceError("conflict", "Payment is already fully captured");
  }

  // The authorization can exceed what the order owes: the collection amount
  // never drops below the authorized floor, so a cart that shrank after
  // authorization keeps the larger authorized amount. Capture is capped by
  // the order total to avoid charging for items the buyer removed.
  let orderRemaining: number | null = null;
  if (collection.orderId) {
    const orderDto = await getOrderById(db, storeId, collection.orderId);
    orderRemaining = Math.max(
      orderDto.total - collection.capturedAmount,
      0
    );
  }

  const capturable =
    orderRemaining === null ? remaining : Math.min(remaining, orderRemaining);

  if (capturable <= 0) {
    throw new CommerceError(
      "conflict",
      "Payment is already captured for this order"
    );
  }

  const captureAmount = amount ?? capturable;
  if (captureAmount <= 0 || captureAmount > capturable) {
    throw new CommerceError(
      "invalid_data",
      `amount must be between 1 and ${capturable}`
    );
  }

  if (provider.external && !provider.supportsMultipleCaptures && captures.length > 0) {
    throw new CommerceError(
      "conflict",
      "This payment provider supports a single capture per payment"
    );
  }

  const captureId = newId(ID_PREFIX.capture);

  let reference = captureId;
  let providerMetadata: ProviderData | null = null;

  if (provider.external) {
    if (!provider.capture) {
      throw new CommerceError(
        "invalid_data",
        `Payment provider cannot capture: ${provider.id}`
      );
    }
    const result = await provider.capture({
      storeId,
      collectionId: collection.id,
      paymentId,
      captureId,
      amount: captureAmount,
      currencyCode: paymentRow.currencyCode,
      paymentData: paymentRow.data,
      idempotencyKey: idempotencyKey!,
    });
    reference = result.reference;
    providerMetadata = {
      provider: provider.id,
      ...(result.data ?? {}),
    };
  }

  const now = new Date();
  const completed = capturedSoFar + captureAmount >= collection.amount;
  const statements: BatchItem<"sqlite">[] = [
    db.insert(capture).values({
      id: captureId,
      storeId,
      paymentId,
      amount: captureAmount,
      reference,
      idempotencyKey,
      metadata: providerMetadata,
    }),
    db
      .update(paymentCollection)
      .set({
        capturedAmount: sql`${paymentCollection.capturedAmount} + ${captureAmount}`,
        status: sql`CASE
          WHEN ${paymentCollection.capturedAmount} + ${captureAmount} >= ${paymentCollection.amount}
          THEN 'completed'
          ELSE 'partially_captured'
        END`,
        completedAt: sql`CASE
          WHEN ${paymentCollection.capturedAmount} + ${captureAmount} >= ${paymentCollection.amount}
          THEN ${now.getTime()}
          ELSE ${paymentCollection.completedAt}
        END`,
      })
      .where(
        and(
          eq(paymentCollection.id, collection.id),
          eq(paymentCollection.storeId, storeId)
        )
      ),
  ];

  // Mark the payment fully captured from the rows that exist after the
  // capture insert, not from a stale pre-read.
  statements.push(
    db
      .update(payment)
      .set({ capturedAt: now })
      .where(
        and(
          eq(payment.id, paymentId),
          sql`(SELECT COALESCE(SUM(${capture.amount}), 0) FROM ${capture} WHERE ${capture.paymentId} = ${paymentId}) >= ${paymentRow.amount}`
        )
      )
  );

  const orderId = await resolveOrderId(db, storeId, collection);
  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "payment.captured",
      aggregateType: "payment",
      aggregateId: paymentId,
      payload: {
        payment_id: paymentId,
        payment_collection_id: collection.id,
        order_id: orderId,
        amount: captureAmount,
        fully_captured: completed,
      },
    })
  );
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
          paymentStatus: orderPaymentStatusSql(collection.id),
        })
        .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
    );
  }

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      const [replayed] = await db
        .select()
        .from(capture)
        .where(
          and(
            eq(capture.storeId, storeId),
            eq(capture.paymentId, paymentId),
            idempotencyKey
              ? or(
                  eq(capture.idempotencyKey, idempotencyKey),
                  eq(capture.reference, reference)
                )
              : eq(capture.reference, reference)
          )
        )
        .limit(1);
      if (replayed) {
        return await getPaymentCollectionForStore(
          db,
          storeId,
          collection.id
        );
      }
    }
    throw error;
  }

  return await getPaymentCollectionForStore(db, storeId, collection.id);
}

function parseCaptureIdempotencyKey(input: CapturePaymentRequest): string | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new CommerceError("invalid_data", "body must be an object");
  }
  return (
    optionalString(input, "idempotency_key", { maxLength: 255 }) ?? null
  );
}
