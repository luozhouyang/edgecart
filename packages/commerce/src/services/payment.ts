import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { inChunks } from "../common/chunks";
import {
  CommerceError,
  errorMatchesConstraint,
  isUniqueViolation,
} from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import type { ListParams } from "../common/pagination";
import {
  expectObject,
  optionalMetadata,
  optionalNumber,
  optionalString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import {
  toPaymentCollectionDTO,
  toPaymentDTO,
  toPaymentWebhookEventDTO,
  type CaptureRow,
  type PaymentCollectionDTO,
  type PaymentCollectionRow,
  type PaymentDTO,
  type PaymentRow,
  type PaymentSessionRow,
  type RefundRow,
} from "../dto/payment";
import {
  capture,
  payment,
  paymentCollection,
  paymentSession,
  paymentWebhookEvent,
  refund,
  type RefundStatus,
} from "../schema/payment";
import { order, type OrderPaymentStatus } from "../schema/order";
import {
  orderClaim,
  orderExchange,
  orderReturn,
} from "../schema/order-change";
import { getCartForStore } from "./cart";
import { buildOutboxEventStatement } from "./observability";
import { getOrderById } from "./order";
import {
  manualPaymentProvider,
  type PaymentProvider,
  type PaymentProviderOptions,
  type PaymentWebhookEvent,
} from "./payment-provider";
import { cancelActivePaymentSessionsForAmountChange } from "./payment-reconcile";

export const SUPPORTED_PAYMENT_PROVIDERS = ["manual", "stripe"] as const;

export async function createPaymentCollectionForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown,
  options: PaymentProviderOptions = {}
): Promise<PaymentCollectionDTO> {
  const input = parseCreateCollectionInput(body);

  if (!input.cartId && !input.orderId) {
    throw new CommerceError(
      "invalid_data",
      "cart_id or order_id is required"
    );
  }

  let cartId: string | null = input.cartId ?? null;
  let orderId: string | null = input.orderId ?? null;
  let amount: number;
  let currencyCode: string;

  if (orderId) {
    const existingOrder = await getOrderById(db, storeId, orderId);
    cartId = existingOrder.cart_id;
    amount = existingOrder.total;
    currencyCode = existingOrder.currency_code;
  } else {
    const cart = await getCartForStore(db, storeId, cartId!);
    amount = cart.total;
    currencyCode = cart.currency_code;

    const [existingOrder] = await db
      .select({ id: order.id })
      .from(order)
      .where(
        and(
          eq(order.storeId, storeId),
          eq(order.cartId, cartId!),
          isNull(order.deletedAt)
        )
      )
      .limit(1);
    orderId = existingOrder?.id ?? null;
  }

  const [existing] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        cartId
          ? eq(paymentCollection.cartId, cartId)
          : eq(paymentCollection.orderId, orderId!)
      )
    )
    .limit(1);

  if (existing) {
    return await refreshCollection(
      db,
      storeId,
      existing,
      {
        amount,
        cartId,
        orderId,
      },
      options
    );
  }

  if (amount <= 0) {
    throw new CommerceError(
      "invalid_data",
      "Payment collection amount must be greater than zero"
    );
  }

  const collectionId = newId(ID_PREFIX.paymentCollection);

  try {
    await db.insert(paymentCollection).values({
      id: collectionId,
      storeId,
      cartId,
      orderId,
      currencyCode,
      amount,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const [raced] = await db
        .select()
        .from(paymentCollection)
        .where(
          and(
            eq(paymentCollection.storeId, storeId),
            cartId
              ? eq(paymentCollection.cartId, cartId)
              : eq(paymentCollection.orderId, orderId!)
          )
        )
        .limit(1);
      if (raced) {
        return await loadCollectionDTO(db, storeId, raced);
      }
    }
    throw error;
  }

  const [row] = await db
    .select()
    .from(paymentCollection)
    .where(eq(paymentCollection.id, collectionId))
    .limit(1);

  return await loadCollectionDTO(db, storeId, row!);
}

export async function getPaymentCollectionForStore(
  db: CommerceDatabase,
  storeId: string,
  collectionId: string
): Promise<PaymentCollectionDTO> {
  const row = await getCollectionRow(db, storeId, collectionId);
  return await loadCollectionDTO(db, storeId, row);
}

export async function createPaymentSessionForStore(
  db: CommerceDatabase,
  storeId: string,
  collectionId: string,
  body: unknown,
  options: PaymentProviderOptions = {}
): Promise<PaymentCollectionDTO> {
  const input = parseCreateSessionInput(body);
  const collection = await getCollectionRow(db, storeId, collectionId);

  if (
    collection.status === "completed" ||
    collection.status === "canceled" ||
    collection.status === "failed"
  ) {
    throw new CommerceError(
      "conflict",
      `Payment collection is ${collection.status}`
    );
  }
  if (collection.status === "authorized") {
    throw new CommerceError(
      "conflict",
      "Payment collection is already authorized"
    );
  }

  const activeSessions = await db
    .select({
      id: paymentSession.id,
      providerId: paymentSession.providerId,
      data: paymentSession.data,
    })
    .from(paymentSession)
    .where(
      and(
        eq(paymentSession.storeId, storeId),
        eq(paymentSession.paymentCollectionId, collectionId),
        inArray(paymentSession.status, [
          "pending",
          "requires_more",
          "pending_authorization",
        ])
      )
    );

  // An *external* session with no provider data never got its
  // `client_secret`: the Worker failed between the intent call and the D1
  // write. It cannot be confirmed, so retire it rather than let it block a
  // replacement through the active-session unique index. Manual sessions
  // legitimately carry no data.
  const unusable = activeSessions.filter(
    (session) => session.providerId !== "manual" && session.data === null
  );
  if (unusable.length > 0) {
    await db
      .update(paymentSession)
      .set({ status: "error" })
      .where(
        and(
          eq(paymentSession.storeId, storeId),
          inArray(
            paymentSession.id,
            unusable.map((session) => session.id)
          ),
          eq(paymentSession.status, "pending")
        )
      );
  }

  if (activeSessions.length > unusable.length) {
    throw new CommerceError(
      "conflict",
      "A payment session is already active for this collection"
    );
  }

  const remainingAmount = collection.amount - collection.authorizedAmount;
  if (remainingAmount <= 0) {
    throw new CommerceError(
      "conflict",
      "Payment collection has no remaining authorized amount"
    );
  }

  const provider = resolvePaymentProvider(input.providerId, options);
  const sessionId = newId(ID_PREFIX.paymentSession);

  if (!provider.external) {
    try {
      await db.batch([
        db.insert(paymentSession).values({
          id: sessionId,
          storeId,
          paymentCollectionId: collectionId,
          currencyCode: collection.currencyCode,
          amount: remainingAmount,
          providerId: input.providerId,
          data: input.data ?? null,
          context: input.context ?? null,
          metadata: input.metadata ?? null,
        }),
        db
          .update(paymentCollection)
          .set({ status: "awaiting" })
          .where(
            and(
              eq(paymentCollection.id, collectionId),
              eq(paymentCollection.storeId, storeId)
            )
          ),
      ] as never);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CommerceError(
          "conflict",
          "A payment session is already active for this collection"
        );
      }
      throw error;
    }

    return await getPaymentCollectionForStore(db, storeId, collectionId);
  }

  if (!provider.createSession) {
    throw new CommerceError(
      "invalid_data",
      `Payment provider cannot create sessions: ${provider.id}`
    );
  }

  // External providers need a local session id before the provider call so
  // the provider idempotency key and metadata can refer to it. The row is
  // marked failed if the provider rejects the session.
  try {
    await db.insert(paymentSession).values({
      id: sessionId,
      storeId,
      paymentCollectionId: collectionId,
      currencyCode: collection.currencyCode,
      amount: remainingAmount,
      providerId: input.providerId,
      data: input.data ?? null,
      context: input.context ?? null,
      metadata: input.metadata ?? null,
      status: "pending",
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "conflict",
        "A payment session is already active for this collection"
      );
    }
    throw error;
  }

  try {
    const result = await provider.createSession({
      storeId,
      collectionId,
      sessionId,
      amount: remainingAmount,
      currencyCode: collection.currencyCode,
      metadata: input.metadata ?? null,
    });

    await db.batch([
      db
        .update(paymentSession)
        .set({
          data: { ...(input.data ?? {}), ...result.data },
          status: result.status ?? "pending_authorization",
        })
        .where(
          and(
            eq(paymentSession.id, sessionId),
            eq(paymentSession.storeId, storeId)
          )
        ),
      db
        .update(paymentCollection)
        .set({ status: "awaiting" })
        .where(
          and(
            eq(paymentCollection.id, collectionId),
            eq(paymentCollection.storeId, storeId)
          )
        ),
    ] as never);
  } catch (error) {
    try {
      await db
        .update(paymentSession)
        .set({ status: "error" })
        .where(
          and(
            eq(paymentSession.id, sessionId),
            eq(paymentSession.storeId, storeId)
          )
        );
    } catch (updateError) {
      console.error(
        `Failed to mark payment session ${sessionId} as errored`,
        updateError
      );
    }
    throw error;
  }

  return await getPaymentCollectionForStore(db, storeId, collectionId);
}

interface FinalizeAuthorizationInput {
  data?: Record<string, unknown>;
  captured?: boolean;
  captureReference?: string | null;
  /**
   * Amount actually captured when the provider reports it. Defaults to the
   * session amount for providers that capture the full authorization.
   */
  capturedAmount?: number;
}

/**
 * Writes the payment row, collection counters and (when the provider already
 * captured the money) a capture row in one D1 batch. The unique index on
 * payment_session_id plus the payment amount trigger reject a concurrent
 * duplicate authorization atomically.
 */
async function finalizePaymentAuthorization(
  db: CommerceDatabase,
  storeId: string,
  session: PaymentSessionRow,
  collection: PaymentCollectionRow,
  input: FinalizeAuthorizationInput = {}
): Promise<void> {
  const paymentId = newId(ID_PREFIX.payment);
  const now = new Date();
  const orderId = await resolveOrderId(db, storeId, collection);
  const captured = input.captured === true;
  const captureReference =
    input.captureReference ?? (captured ? paymentId : null);
  const capturedAmount =
    captured && input.capturedAmount !== undefined
      ? input.capturedAmount
      : session.amount;

  const statements: unknown[] = [
    db
      .update(paymentSession)
      .set({
        status: "authorized",
        authorizedAt: now,
        data: {
          ...(session.data ?? {}),
          ...(input.data ?? {}),
          authorized: true,
        },
      })
      .where(
        and(
          eq(paymentSession.id, session.id),
          inArray(paymentSession.status, [
            "pending",
            "requires_more",
            "pending_authorization",
            "authorized",
          ])
        )
      ),
    db.insert(payment).values({
      id: paymentId,
      storeId,
      paymentCollectionId: collection.id,
      paymentSessionId: session.id,
      amount: session.amount,
      currencyCode: session.currencyCode,
      providerId: session.providerId,
      data: {
        provider: session.providerId,
        authorized: true,
        ...(input.data ?? {}),
      },
      capturedAt: captured ? now : null,
    }),
    db
      .update(paymentCollection)
      .set({
        authorizedAmount: sql`${paymentCollection.authorizedAmount} + ${session.amount}`,
        ...(captured
          ? {
              capturedAmount: sql`${paymentCollection.capturedAmount} + ${capturedAmount}`,
              completedAt: sql`CASE
                WHEN ${paymentCollection.capturedAmount} + ${capturedAmount} >= ${paymentCollection.amount}
                THEN ${now.getTime()}
                ELSE ${paymentCollection.completedAt}
              END`,
            }
          : {}),
        status: captured
          ? sql`CASE
              WHEN ${paymentCollection.capturedAmount} + ${capturedAmount} >= ${paymentCollection.amount}
              THEN 'completed'
              ELSE 'partially_captured'
            END`
          : sql`CASE
              WHEN ${paymentCollection.authorizedAmount} + ${session.amount} >= ${paymentCollection.amount}
              THEN 'authorized'
              ELSE 'partially_authorized'
            END`,
      })
      .where(
        and(
          eq(paymentCollection.id, collection.id),
          eq(paymentCollection.storeId, storeId)
        )
      ),
  ];

  if (captured) {
    statements.push(
      db.insert(capture).values({
        id: newId(ID_PREFIX.capture),
        storeId,
        paymentId,
        // A provider-side partial capture must be recorded at the amount
        // actually taken, otherwise refunds could exceed the captured money.
        amount: capturedAmount,
        reference: captureReference,
        metadata: { provider: session.providerId, source: "authorization" },
      })
    );
  }

  statements.push(
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "payment.authorized",
      aggregateType: "payment",
      aggregateId: paymentId,
      payload: {
        payment_id: paymentId,
        payment_collection_id: collection.id,
        order_id: orderId,
        amount: session.amount,
      },
    })
  );

  if (captured) {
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
          amount: capturedAmount,
          fully_captured: capturedAmount >= session.amount,
        },
      })
    );
  }

  if (orderId) {
    statements.push(
      db
        .update(order)
        .set({
          status: captured
            ? sql`CASE
                WHEN ${order.status} IN ('canceled', 'archived') THEN ${order.status}
                WHEN (SELECT ${paymentCollection.capturedAmount} >= ${paymentCollection.amount}
                      FROM ${paymentCollection} WHERE ${paymentCollection.id} = ${collection.id})
                THEN 'completed'
                ELSE ${order.status}
              END`
            : order.status,
          paymentStatus: orderPaymentStatusSql(collection.id),
        })
        .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
    );
  }

  await db.batch(statements as never);
}

export async function authorizePaymentSessionForStore(
  db: CommerceDatabase,
  storeId: string,
  sessionId: string,
  options: PaymentProviderOptions = {}
): Promise<PaymentCollectionDTO> {
  const [session] = await db
    .select()
    .from(paymentSession)
    .where(
      and(
        eq(paymentSession.id, sessionId),
        eq(paymentSession.storeId, storeId)
      )
    )
    .limit(1);

  if (!session) {
    throw new CommerceError("not_found", "Payment session not found");
  }

  const collection = await getCollectionRow(
    db,
    storeId,
    session.paymentCollectionId
  );

  const [existingPayment] = await db
    .select({ id: payment.id })
    .from(payment)
    .where(eq(payment.paymentSessionId, sessionId))
    .limit(1);

  if (session.status === "authorized" && existingPayment) {
    return await getPaymentCollectionForStore(db, storeId, collection.id);
  }

  if (!["pending", "requires_more", "pending_authorization"].includes(session.status)) {
    throw new CommerceError(
      "conflict",
      `Payment session is ${session.status}`
    );
  }

  if (collection.authorizedAmount + session.amount > collection.amount) {
    throw new CommerceError(
      "conflict",
      "Payment collection is already fully authorized"
    );
  }

  if (await paymentTargetIsTerminal(db, storeId, collection)) {
    throw new CommerceError(
      "conflict",
      `Payment collection is ${collection.status}`
    );
  }

  const provider = resolvePaymentProvider(session.providerId, options);

  if (!provider.external) {
    try {
      await finalizePaymentAuthorization(db, storeId, session, collection);
    } catch (error) {
      if (isUniqueViolation(error)) {
        const [raced] = await db
          .select({ id: payment.id })
          .from(payment)
          .where(eq(payment.paymentSessionId, session.id))
          .limit(1);
        if (raced) {
          return await getPaymentCollectionForStore(db, storeId, collection.id);
        }
      }
      throw error;
    }
    return await getPaymentCollectionForStore(db, storeId, collection.id);
  }

  if (!provider.authorizeSession) {
    throw new CommerceError(
      "invalid_data",
      `Payment provider cannot authorize sessions: ${provider.id}`
    );
  }

  const result = await provider.authorizeSession({
    storeId,
    collectionId: collection.id,
    sessionId: session.id,
    amount: session.amount,
    currencyCode: session.currencyCode,
    sessionData: session.data,
  });

  if (result.status === "requires_action") {
    await db
      .update(paymentSession)
      .set({ status: "requires_more" })
      .where(
        and(
          eq(paymentSession.id, session.id),
          eq(paymentSession.storeId, storeId)
        )
      );
    throw new CommerceError(
      "conflict",
      "Payment is not authorized yet; complete the provider action first"
    );
  }

  if (result.status === "failed") {
    await db
      .update(paymentSession)
      .set({ status: "error" })
      .where(
        and(
          eq(paymentSession.id, session.id),
          eq(paymentSession.storeId, storeId)
        )
      );
    throw new CommerceError("conflict", "Payment authorization failed");
  }

  try {
    await finalizePaymentAuthorization(db, storeId, session, collection, {
      data: result.data,
      captured: result.status === "captured",
      captureReference: result.captureReference ?? null,
      capturedAmount:
        result.capturedAmount === null
          ? undefined
          : result.capturedAmount ?? undefined,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const [raced] = await db
        .select({ id: payment.id })
        .from(payment)
        .where(eq(payment.paymentSessionId, session.id))
        .limit(1);
      if (raced) {
        return await getPaymentCollectionForStore(db, storeId, collection.id);
      }
    }
    throw error;
  }

  return await getPaymentCollectionForStore(db, storeId, collection.id);
}

export async function capturePaymentForStore(
  db: CommerceDatabase,
  storeId: string,
  paymentId: string,
  body: unknown,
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
  let providerMetadata: Record<string, unknown> | null = null;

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
  const statements: unknown[] = [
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
    await db.batch(statements as never);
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

export interface RefundPaymentOptions extends PaymentProviderOptions {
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
  }) => unknown[];
}

export async function refundPaymentForStore(
  db: CommerceDatabase,
  storeId: string,
  paymentId: string,
  body: unknown,
  options: RefundPaymentOptions = {}
): Promise<PaymentCollectionDTO> {
  const paymentRow = await getPaymentRow(db, storeId, paymentId);
  const collection = await getCollectionRow(
    db,
    storeId,
    paymentRow.paymentCollectionId
  );
  const requested = parseAmountInput(body, "amount");
  const requestedKey = parseRefundIdempotencyKey(body);
  const requestedMetadata = parseRefundMetadata(body);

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
      return await getPaymentCollectionForStore(
        db,
        storeId,
        collection.id
      );
    }
  }

  const provider = resolvePaymentProvider(paymentRow.providerId, options);

  // External money movement must be keyed by business intent, never by the
  // amount: two separate same-amount refunds are legitimate and must not be
  // collapsed into one.
  if (provider.external && !requestedKey) {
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

  const refundId = newId(ID_PREFIX.refund);

  let reference = refundId;
  let providerMetadata: Record<string, unknown> | null = requestedMetadata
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

  const statements: unknown[] = [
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
        .set({ paymentStatus: orderPaymentStatusSql(collection.id) })
        .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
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

  try {
    await db.batch(statements as never);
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
    throw error;
  }

  return await getPaymentCollectionForStore(db, storeId, collection.id);
}

export interface PaymentCollectionListResult {
  paymentCollections: PaymentCollectionDTO[];
  count: number;
}

export async function listPaymentCollectionsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { status?: string; orderId?: string; cartId?: string } = {}
): Promise<PaymentCollectionListResult> {
  const conditions: SQL[] = [eq(paymentCollection.storeId, storeId)];
  if (filters.status) {
    conditions.push(eq(paymentCollection.status, filters.status as never));
  }
  if (filters.orderId) {
    conditions.push(eq(paymentCollection.orderId, filters.orderId));
  }
  if (filters.cartId) {
    conditions.push(eq(paymentCollection.cartId, filters.cartId));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(paymentCollection)
    .where(where);

  const orderColumn =
    params.order?.field === "updated_at"
      ? paymentCollection.updatedAt
      : paymentCollection.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(paymentCollection)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  return {
    paymentCollections: await loadCollectionDTOs(db, storeId, rows),
    count: Number(value),
  };
}

export interface PaymentListResult {
  payments: PaymentDTO[];
  count: number;
}

export async function listPaymentsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { paymentCollectionId?: string } = {}
): Promise<PaymentListResult> {
  const conditions: SQL[] = [eq(payment.storeId, storeId)];
  if (filters.paymentCollectionId) {
    conditions.push(
      eq(payment.paymentCollectionId, filters.paymentCollectionId)
    );
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(payment)
    .where(where);

  const orderColumn =
    params.order?.field === "updated_at"
      ? payment.updatedAt
      : payment.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(payment)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const rowsWithRelations = await loadPaymentDTOs(db, storeId, rows);
  return { payments: rowsWithRelations, count: Number(value) };
}

export async function getPaymentForStore(
  db: CommerceDatabase,
  storeId: string,
  paymentId: string
): Promise<PaymentDTO> {
  const row = await getPaymentRow(db, storeId, paymentId);
  const [dto] = await loadPaymentDTOs(db, storeId, [row]);
  return dto;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function readObjectMetadata(
  object: Record<string, unknown>
): Record<string, unknown> {
  const metadata = object.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    return metadata as Record<string, unknown>;
  }
  return {};
}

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

    const statements: unknown[] = [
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
            paymentStatus: orderPaymentStatusSql(collection.id),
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
      await db.batch(statements as never);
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
  metadata: Record<string, unknown>,
  refundedAt: Date
): unknown[] {
  const statements: unknown[] = [];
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

async function processStripeRefundEvent(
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
  const statements: unknown[] = [];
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
        .set({ paymentStatus: orderPaymentStatusSql(collection.id) })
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
    await db.batch(statements as never);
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

/**
 * Records a provider webhook event and processes it idempotently. Duplicate
 * deliveries of an already-processed event return immediately; a previously
 * recorded but unprocessed event is retried. Processing failures leave the
 * event unprocessed and rethrow so the provider retries.
 */
export async function handlePaymentWebhookEvent(
  db: CommerceDatabase,
  providerId: string,
  event: PaymentWebhookEvent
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
  payload: Record<string, unknown>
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

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

async function getCollectionRow(
  db: CommerceDatabase,
  storeId: string,
  collectionId: string
): Promise<PaymentCollectionRow> {
  const [row] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.id, collectionId),
        eq(paymentCollection.storeId, storeId)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Payment collection not found");
  }

  return row;
}

async function getPaymentRow(
  db: CommerceDatabase,
  storeId: string,
  paymentId: string
): Promise<PaymentRow> {
  const [row] = await db
    .select()
    .from(payment)
    .where(and(eq(payment.id, paymentId), eq(payment.storeId, storeId)))
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Payment not found");
  }

  return row;
}

/**
 * Reconciles a collection that already exists for a cart or order with the
 * cart's current total. The amount is never reduced below what has already
 * been authorized or captured, and terminal collections are left untouched.
 */
async function refreshCollection(
  db: CommerceDatabase,
  storeId: string,
  row: PaymentCollectionRow,
  current: {
    amount: number;
    cartId: string | null;
    orderId: string | null;
  },
  options: PaymentProviderOptions = {}
): Promise<PaymentCollectionDTO> {
  if (row.status === "completed" || row.status === "canceled") {
    return await loadCollectionDTO(db, storeId, row);
  }

  const patch: {
    cartId?: string;
    orderId?: string;
    amount?: number;
    status?: SQL;
  } = {};

  if (current.cartId && !row.cartId) {
    patch.cartId = current.cartId;
  }
  if (current.orderId && !row.orderId) {
    patch.orderId = current.orderId;
  }
  if (current.amount > 0 && current.amount !== row.amount) {
    const floor = Math.max(row.authorizedAmount, row.capturedAmount);
    const nextAmount = Math.max(current.amount, floor);
    if (nextAmount !== row.amount) {
      patch.amount = nextAmount;
      // A raised total can outgrow what is authorized; the stored status must
      // follow, otherwise `createPaymentSessionForStore` would keep rejecting
      // the remainder session as "already authorized".
      patch.status = sql`CASE
        WHEN ${paymentCollection.capturedAmount} >= ${nextAmount} THEN 'completed'
        WHEN ${paymentCollection.capturedAmount} > 0 THEN 'partially_captured'
        WHEN ${paymentCollection.authorizedAmount} >= ${nextAmount} THEN 'authorized'
        WHEN ${paymentCollection.authorizedAmount} > 0 THEN 'partially_authorized'
        ELSE 'awaiting'
      END`;
    }
  }

  if (Object.keys(patch).length === 0) {
    return await loadCollectionDTO(db, storeId, row);
  }

  if (patch.amount !== undefined) {
    await cancelActivePaymentSessionsForAmountChange(
      db,
      storeId,
      row,
      patch.amount,
      options
    );
  }

  try {
    await db
      .update(paymentCollection)
      .set(patch)
      .where(
        and(
          eq(paymentCollection.id, row.id),
          eq(paymentCollection.storeId, storeId)
        )
      );
  } catch (error) {
    if (
      !isUniqueViolation(error) ||
      (!patch.cartId && !patch.orderId)
    ) {
      throw error;
    }
    // Another collection was linked to this cart/order concurrently; prefer
    // the existing linkage instead of surfacing a raw constraint failure.
    const [raced] = await db
      .select()
      .from(paymentCollection)
      .where(
        and(
          eq(paymentCollection.storeId, storeId),
          patch.cartId
            ? eq(paymentCollection.cartId, patch.cartId)
            : eq(paymentCollection.orderId, patch.orderId!)
        )
      )
      .limit(1);
    if (raced) {
      return await loadCollectionDTO(db, storeId, raced);
    }
    throw new CommerceError(
      "conflict",
      "A payment collection already exists for this cart or order"
    );
  }

  const [updated] = await db
    .select()
    .from(paymentCollection)
    .where(eq(paymentCollection.id, row.id))
    .limit(1);

  return await loadCollectionDTO(db, storeId, updated ?? row);
}

/**
 * Derives the order payment status from the collection row as it exists when
 * the statement runs, so it is safe to place after counter updates in a batch.
 */
function orderPaymentStatusSql(
  collectionId: string
): SQL<OrderPaymentStatus> {
  return sql<OrderPaymentStatus>`(
    SELECT CASE
      WHEN refunded_amount > 0 AND refunded_amount >= captured_amount THEN 'refunded'
      WHEN refunded_amount > 0 THEN 'partially_refunded'
      WHEN captured_amount >= amount THEN 'captured'
      WHEN captured_amount > 0 THEN 'partially_captured'
      WHEN authorized_amount >= amount THEN 'authorized'
      WHEN authorized_amount > 0 THEN 'partially_authorized'
      ELSE 'not_paid'
    END
    FROM ${paymentCollection}
    WHERE ${paymentCollection.id} = ${collectionId}
  )`;
}

async function loadCollectionDTO(
  db: CommerceDatabase,
  storeId: string,
  row: PaymentCollectionRow
): Promise<PaymentCollectionDTO> {
  const [dto] = await loadCollectionDTOs(db, storeId, [row]);
  return dto;
}

async function loadCollectionDTOs(
  db: CommerceDatabase,
  storeId: string,
  rows: PaymentCollectionRow[]
): Promise<PaymentCollectionDTO[]> {
  if (rows.length === 0) {
    return [];
  }

  const ids = rows.map((row) => row.id);

  const [sessions, paymentRows] = await Promise.all([
    inChunks(ids, (part) =>
      db
        .select()
        .from(paymentSession)
        .where(
          and(
            eq(paymentSession.storeId, storeId),
            inArray(paymentSession.paymentCollectionId, part)
          )
        )
        .orderBy(asc(paymentSession.createdAt))
    ),
    inChunks(ids, (part) =>
      db
        .select()
        .from(payment)
        .where(
          and(
            eq(payment.storeId, storeId),
            inArray(payment.paymentCollectionId, part)
          )
        )
        .orderBy(asc(payment.createdAt))
    ),
  ]);

  const paymentDTOs = await loadPaymentDTOs(db, storeId, paymentRows);
  const paymentDTOById = new Map(paymentDTOs.map((dto) => [dto.id, dto]));

  return rows.map((row) =>
    toPaymentCollectionDTO(
      row,
      sessions.filter(
        (session) => session.paymentCollectionId === row.id
      ),
      paymentRows
        .filter((paymentRow) => paymentRow.paymentCollectionId === row.id)
        .map((paymentRow) => paymentDTOById.get(paymentRow.id)!)
    )
  );
}

async function loadPaymentDTOs(
  db: CommerceDatabase,
  storeId: string,
  rows: PaymentRow[]
): Promise<PaymentDTO[]> {
  if (rows.length === 0) {
    return [];
  }

  const ids = rows.map((row) => row.id);

  const [captures, refunds] = await Promise.all([
    inChunks(ids, (part) =>
      db
        .select()
        .from(capture)
        .where(
          and(
            eq(capture.storeId, storeId),
            inArray(capture.paymentId, part)
          )
        )
    ),
    inChunks(ids, (part) =>
      db
        .select()
        .from(refund)
        .where(
          and(eq(refund.storeId, storeId), inArray(refund.paymentId, part))
        )
    ),
  ]);

  const capturesByPayment = groupByPayment(captures);
  const refundsByPayment = groupByPayment(refunds);

  return rows.map((row) =>
    toPaymentDTO(
      row,
      capturesByPayment.get(row.id) ?? [],
      refundsByPayment.get(row.id) ?? []
    )
  );
}

function groupByPayment<T extends CaptureRow | RefundRow>(
  rows: T[]
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.paymentId) ?? [];
    list.push(row);
    map.set(row.paymentId, list);
  }
  return map;
}

async function resolveOrderId(
  db: CommerceDatabase,
  storeId: string,
  collection: PaymentCollectionRow
): Promise<string | null> {
  if (collection.orderId) {
    return collection.orderId;
  }
  if (!collection.cartId) {
    return null;
  }

  const [row] = await db
    .select({ id: order.id })
    .from(order)
    .where(
      and(
        eq(order.storeId, storeId),
        eq(order.cartId, collection.cartId),
        isNull(order.deletedAt)
      )
    )
    .limit(1);

  return row?.id ?? null;
}

const TERMINAL_COLLECTION_STATUSES = new Set([
  "canceled",
  "failed",
  "completed",
]);

/**
 * True when local state forbids new money movement: a canceled/failed/
 * completed collection or a canceled/archived order. Late provider webhooks
 * must not resurrect these states.
 */
async function paymentTargetIsTerminal(
  db: CommerceDatabase,
  storeId: string,
  collection: PaymentCollectionRow
): Promise<boolean> {
  if (TERMINAL_COLLECTION_STATUSES.has(collection.status)) {
    return true;
  }

  const orderId = await resolveOrderId(db, storeId, collection);
  if (!orderId) {
    return false;
  }

  const [orderRow] = await db
    .select({ status: order.status })
    .from(order)
    .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
    .limit(1);

  return (
    orderRow?.status === "canceled" || orderRow?.status === "archived"
  );
}

function resolveOrderPaymentStatus(amounts: {
  amount: number;
  authorized: number;
  captured: number;
  refunded: number;
}): OrderPaymentStatus {
  if (amounts.refunded > 0) {
    return amounts.refunded >= amounts.captured
      ? "refunded"
      : "partially_refunded";
  }
  if (amounts.captured >= amounts.amount) {
    return "captured";
  }
  if (amounts.captured > 0) {
    return "partially_captured";
  }
  if (amounts.authorized >= amounts.amount) {
    return "authorized";
  }
  if (amounts.authorized > 0) {
    return "partially_authorized";
  }
  return "not_paid";
}

function assertProvider(providerId: string): void {
  if (!SUPPORTED_PAYMENT_PROVIDERS.includes(providerId as never)) {
    throw new CommerceError(
      "invalid_data",
      `Unsupported payment provider: ${providerId}`
    );
  }
}

function resolvePaymentProvider(
  providerId: string,
  options: PaymentProviderOptions
): PaymentProvider {
  if (providerId === "manual") {
    return manualPaymentProvider;
  }

  const provider = options.resolveProvider?.(providerId);
  if (provider && provider.id === providerId) {
    return provider;
  }

  // Unknown ids are rejected; supported ids without an adapter (for example
  // stripe without STRIPE_SECRET_KEY) report a configuration error instead.
  assertProvider(providerId);
  throw new CommerceError(
    "invalid_data",
    `Payment provider is not configured: ${providerId}`
  );
}

function parseCreateCollectionInput(input: unknown): {
  cartId?: string;
  orderId?: string;
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const cartId = optionalString(body, "cart_id", { maxLength: 64 });
  const orderId = optionalString(body, "order_id", { maxLength: 64 });
  const metadata = optionalMetadata(body);

  return {
    ...(cartId !== undefined ? { cartId } : {}),
    ...(orderId !== undefined ? { orderId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseCreateSessionInput(input: unknown): {
  providerId: string;
  data?: Record<string, unknown>;
  context?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
} {
  const body = expectObject(input);
  const providerId =
    optionalString(body, "provider_id", { maxLength: 64 }) ?? "manual";
  const metadata = optionalMetadata(body);

  return {
    providerId,
    ...(body.data !== undefined
      ? { data: expectObject(body.data, "data") }
      : {}),
    ...(body.context !== undefined
      ? { context: expectObject(body.context, "context") }
      : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseRefundIdempotencyKey(input: unknown): string | null {
  const body = expectObject(input);
  return (
    optionalString(body, "idempotency_key", { maxLength: 255 }) ?? null
  );
}

function parseCaptureIdempotencyKey(input: unknown): string | null {
  const body = expectObject(input);
  return (
    optionalString(body, "idempotency_key", { maxLength: 255 }) ?? null
  );
}

function parseRefundMetadata(
  input: unknown
): Record<string, unknown> | null {
  return optionalMetadata(expectObject(input)) ?? null;
}

function parseAmountInput(
  input: unknown,
  field: string
): number | undefined {
  const body = expectObject(input);
  const amount = optionalNumber(body, field);
  if (amount === undefined) {
    return undefined;
  }
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be a positive integer in minor units`
    );
  }
  return amount;
}
