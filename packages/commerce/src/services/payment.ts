import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { inChunks } from "../common/chunks";
import { CommerceError, isUniqueViolation } from "../common/errors";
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
  type RefundRow,
} from "../dto/payment";
import { capture, payment, paymentCollection, paymentSession, paymentWebhookEvent, refund } from "../schema/payment";
import { order, type OrderPaymentStatus } from "../schema/order";
import { getCartForStore } from "./cart";
import { buildOutboxEventStatement } from "./observability";
import { getOrderById } from "./order";

export const SUPPORTED_PAYMENT_PROVIDERS = ["manual"] as const;

export async function createPaymentCollectionForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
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
    return await refreshCollection(db, storeId, existing, {
      amount,
      cartId,
      orderId,
    });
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
  body: unknown
): Promise<PaymentCollectionDTO> {
  const input = parseCreateSessionInput(body);
  const collection = await getCollectionRow(db, storeId, collectionId);

  if (collection.status === "completed" || collection.status === "canceled") {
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
  assertProvider(input.providerId);

  const sessionId = newId(ID_PREFIX.paymentSession);

  await db.batch([
    db.insert(paymentSession).values({
      id: sessionId,
      storeId,
      paymentCollectionId: collectionId,
      currencyCode: collection.currencyCode,
      amount: collection.amount,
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

  return await getPaymentCollectionForStore(db, storeId, collectionId);
}

export async function authorizePaymentSessionForStore(
  db: CommerceDatabase,
  storeId: string,
  sessionId: string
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
    return await loadCollectionDTO(db, storeId, collection);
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

  assertProvider(session.providerId);

  const paymentId = newId(ID_PREFIX.payment);
  const now = new Date();
  const orderId = await resolveOrderId(db, storeId, collection);

  // The payment row and the collection counter are written in one D1 batch.
  // The counter uses a relative increment so concurrent authorizations cannot
  // overwrite each other, and the unique index on payment_session_id plus the
  // payment amount trigger reject the losing request atomically.
  const statements: unknown[] = [
    db
      .update(paymentSession)
      .set({ status: "authorized", authorizedAt: now })
      .where(
        and(
          eq(paymentSession.id, session.id),
          inArray(paymentSession.status, [
            "pending",
            "requires_more",
            "pending_authorization",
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
      data: { provider: session.providerId, authorized: true },
    }),
    db
      .update(paymentCollection)
      .set({
        authorizedAmount: sql`${paymentCollection.authorizedAmount} + ${session.amount}`,
        status: sql`CASE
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

  if (orderId) {
    statements.push(
      db
        .update(order)
        .set({ paymentStatus: orderPaymentStatusSql(collection.id) })
        .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
    );
  }

  await db.batch(statements as never);

  return await getPaymentCollectionForStore(db, storeId, collection.id);
}

export async function capturePaymentForStore(
  db: CommerceDatabase,
  storeId: string,
  paymentId: string,
  body: unknown
): Promise<PaymentCollectionDTO> {
  const paymentRow = await getPaymentRow(db, storeId, paymentId);
  const collection = await getCollectionRow(
    db,
    storeId,
    paymentRow.paymentCollectionId
  );
  const amount = parseAmountInput(body, "amount");

  const captures = await db
    .select()
    .from(capture)
    .where(eq(capture.paymentId, paymentId));
  const capturedSoFar = captures.reduce((sum, row) => sum + row.amount, 0);
  const remaining = paymentRow.amount - capturedSoFar;

  if (remaining <= 0) {
    throw new CommerceError("conflict", "Payment is already fully captured");
  }

  const captureAmount = amount ?? remaining;
  if (captureAmount <= 0 || captureAmount > remaining) {
    throw new CommerceError(
      "invalid_data",
      `amount must be between 1 and ${remaining}`
    );
  }

  const now = new Date();
  const captureId = newId(ID_PREFIX.capture);
  const completed = capturedSoFar + captureAmount >= collection.amount;
  const statements: unknown[] = [
    db.insert(capture).values({
      id: captureId,
      storeId,
      paymentId,
      amount: captureAmount,
      reference: captureId,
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

  await db.batch(statements as never);

  return await getPaymentCollectionForStore(db, storeId, collection.id);
}

export interface RefundPaymentOptions {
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
  const idempotencyKey = parseRefundIdempotencyKey(body);

  if (idempotencyKey) {
    const [existingRefund] = await db
      .select()
      .from(refund)
      .where(
        and(
          eq(refund.storeId, storeId),
          eq(refund.paymentId, paymentId),
          eq(refund.idempotencyKey, idempotencyKey)
        )
      )
      .limit(1);

    if (existingRefund) {
      // Replay: the original request already moved the funds.
      return await getPaymentCollectionForStore(
        db,
        storeId,
        collection.id
      );
    }
  }

  const captures = await db
    .select()
    .from(capture)
    .where(eq(capture.paymentId, paymentId));
  const refunds = await db
    .select()
    .from(refund)
    .where(eq(refund.paymentId, paymentId));

  const captured = captures.reduce((sum, row) => sum + row.amount, 0);
  const refunded = refunds.reduce((sum, row) => sum + row.amount, 0);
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
  const nextRefunded = refunded + refundAmount;
  const orderId = await resolveOrderId(db, storeId, collection);

  const statements: unknown[] = [
    db.insert(refund).values({
      id: refundId,
      storeId,
      paymentId,
      amount: refundAmount,
      reference: refundId,
      idempotencyKey,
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
    // A concurrent request with the same idempotency key won the unique
    // index; its batch (including bookkeeping) is the committed one.
    if (idempotencyKey && isUniqueViolation(error)) {
      const [replayed] = await db
        .select()
        .from(refund)
        .where(
          and(
            eq(refund.storeId, storeId),
            eq(refund.paymentId, paymentId),
            eq(refund.idempotencyKey, idempotencyKey)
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

export interface PaymentCollectionListResult {
  paymentCollections: PaymentCollectionDTO[];
  count: number;
}

export async function listPaymentCollectionsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { status?: string } = {}
): Promise<PaymentCollectionListResult> {
  const conditions: SQL[] = [eq(paymentCollection.storeId, storeId)];
  if (filters.status) {
    conditions.push(eq(paymentCollection.status, filters.status as never));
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
  }
): Promise<PaymentCollectionDTO> {
  if (row.status === "completed" || row.status === "canceled") {
    return await loadCollectionDTO(db, storeId, row);
  }

  const patch: {
    cartId?: string;
    orderId?: string;
    amount?: number;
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
    }
  }

  if (Object.keys(patch).length === 0) {
    return await loadCollectionDTO(db, storeId, row);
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
