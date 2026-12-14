import {
  capture,
  CommerceError,
  ID_PREFIX,
  newId,
  order,
  payment,
  paymentCollection,
  toCaptureDTO,
  toPaymentDTO,
} from "@edgecart/commerce-core";
import type {
  CaptureRow,
  CommerceDatabase,
  PaymentCollectionRow,
  PaymentRow,
} from "@edgecart/commerce-core";
import type {
  CaptureDTO,
  PaymentCollectionDTO,
  PaymentDTO,
} from "@edgecart/contract";
import { buildOutboxEventStatement } from "@edgecart/commerce-observability";
import { getOrderById } from "@edgecart/commerce-orders";
import { and, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { orderPaymentStatusSql } from "./_shared";
import {
  createPaymentCollectionForStore,
  getPaymentCollectionForStore,
} from "./sessions";

export const MANUAL_PAYMENT_PROVIDER_ID = "manual";

export interface RecordManualPaymentInput {
  /** Integer minor units. */
  amount: number;
  /** Replays the earlier manual capture instead of charging twice. */
  idempotencyKey?: string | null;
}

export interface ManualPaymentResult {
  payment: PaymentDTO;
  capture: CaptureDTO;
}

function toManualPaymentResult(
  paymentRow: PaymentRow,
  captureRow: CaptureRow
): ManualPaymentResult {
  return {
    payment: toPaymentDTO(paymentRow, [captureRow]),
    capture: toCaptureDTO(captureRow),
  };
}

/**
 * Finds the collection that belongs to an order. Checkout links the cart's
 * collection by cart id, so the cart lookup is required for orders whose
 * collection was created before the order existed.
 */
async function findOrderCollectionRow(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  cartId: string
): Promise<PaymentCollectionRow | null> {
  const [byOrder] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        eq(paymentCollection.orderId, orderId)
      )
    )
    .limit(1);
  if (byOrder) {
    return byOrder;
  }

  const [byCart] = await db
    .select()
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        eq(paymentCollection.cartId, cartId)
      )
    )
    .limit(1);

  return byCart ?? null;
}

/**
 * Replays a manual capture by idempotency key. The capture unique index is
 * scoped to a payment and every manual payment is a new row, so the lookup
 * joins through the collection instead.
 */
async function findManualCaptureByKey(
  db: CommerceDatabase,
  storeId: string,
  collectionId: string,
  idempotencyKey: string
): Promise<ManualPaymentResult | null> {
  const [row] = await db
    .select({ payment, capture })
    .from(capture)
    .innerJoin(payment, eq(capture.paymentId, payment.id))
    .where(
      and(
        eq(capture.storeId, storeId),
        eq(capture.idempotencyKey, idempotencyKey),
        eq(payment.storeId, storeId),
        eq(payment.paymentCollectionId, collectionId),
        eq(payment.providerId, MANUAL_PAYMENT_PROVIDER_ID)
      )
    )
    .limit(1);

  return row ? toManualPaymentResult(row.payment, row.capture) : null;
}

/**
 * Records money collected outside the platform (cash, bank transfer, ...) as
 * a fully captured manual payment. The order's collection is grown to cover
 * the order total first so a later edit cannot leave the paid amount short.
 *
 * Idempotent when `idempotencyKey` is supplied: a replay returns the first
 * payment/capture pair without touching the collection counters.
 */
export async function recordManualPaymentForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  input: RecordManualPaymentInput
): Promise<ManualPaymentResult> {
  const amount = input.amount;
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new CommerceError(
      "invalid_data",
      "amount must be a positive integer"
    );
  }

  const idempotencyKey = input.idempotencyKey ?? null;
  if (
    idempotencyKey !== null &&
    (typeof idempotencyKey !== "string" ||
      idempotencyKey.length === 0 ||
      idempotencyKey.length > 255)
  ) {
    throw new CommerceError(
      "invalid_data",
      "idempotencyKey must be between 1 and 255 characters"
    );
  }

  const orderDto = await getOrderById(db, storeId, orderId);

  if (orderDto.total <= 0) {
    throw new CommerceError(
      "invalid_data",
      "Order total must be greater than zero"
    );
  }

  let collectionRow = await findOrderCollectionRow(
    db,
    storeId,
    orderId,
    orderDto.cartId
  );
  if (!collectionRow) {
    await createPaymentCollectionForStore(db, storeId, { orderId });
    collectionRow = await findOrderCollectionRow(
      db,
      storeId,
      orderId,
      orderDto.cartId
    );
    if (!collectionRow) {
      throw new CommerceError(
        "conflict",
        "Payment collection could not be created"
      );
    }
  }

  if (idempotencyKey) {
    const replayed = await findManualCaptureByKey(
      db,
      storeId,
      collectionRow.id,
      idempotencyKey
    );
    if (replayed) {
      return replayed;
    }
  }

  if (
    orderDto.status === "canceled" ||
    orderDto.status === "archived"
  ) {
    throw new CommerceError(
      "conflict",
      `Order is ${orderDto.status}`
    );
  }
  if (
    collectionRow.status === "completed" ||
    collectionRow.status === "canceled" ||
    collectionRow.status === "failed"
  ) {
    throw new CommerceError(
      "conflict",
      `Payment collection is ${collectionRow.status}`
    );
  }
  // Money already held by a provider must be captured, not collected a
  // second time offline.
  if (collectionRow.authorizedAmount > collectionRow.capturedAmount) {
    throw new CommerceError(
      "conflict",
      "An authorized payment is awaiting capture"
    );
  }

  const orderRemaining = Math.max(
    orderDto.total - collectionRow.capturedAmount,
    0
  );
  if (orderRemaining <= 0) {
    throw new CommerceError(
      "conflict",
      "Payment is already captured for this order"
    );
  }
  if (amount > orderRemaining) {
    throw new CommerceError(
      "invalid_data",
      `amount must be between 1 and ${orderRemaining}`
    );
  }

  // Align the collection with what the order actually owes. The authorized
  // and captured floors are never reduced: the collection must not claim less
  // money than was already taken.
  const nextAmount = Math.max(
    orderDto.total,
    collectionRow.authorizedAmount,
    collectionRow.capturedAmount
  );
  const capturedTotal = collectionRow.capturedAmount + amount;
  const completed = capturedTotal >= nextAmount;
  const now = new Date();

  const paymentId = newId(ID_PREFIX.payment);
  const captureId = newId(ID_PREFIX.capture);

  const statements: BatchItem<"sqlite">[] = [
    db.insert(payment).values({
      id: paymentId,
      storeId,
      paymentCollectionId: collectionRow.id,
      amount,
      currencyCode: collectionRow.currencyCode,
      providerId: MANUAL_PAYMENT_PROVIDER_ID,
      data: {
        provider: MANUAL_PAYMENT_PROVIDER_ID,
        authorized: true,
        captured: true,
      },
      metadata: { source: "admin_manual" },
      capturedAt: now,
    }),
    db.insert(capture).values({
      id: captureId,
      storeId,
      paymentId,
      amount,
      reference: captureId,
      idempotencyKey,
      metadata: { provider: MANUAL_PAYMENT_PROVIDER_ID, source: "manual" },
    }),
    db
      .update(paymentCollection)
      .set({
        orderId,
        amount: nextAmount,
        authorizedAmount: sql`${paymentCollection.authorizedAmount} + ${amount}`,
        capturedAmount: sql`${paymentCollection.capturedAmount} + ${amount}`,
        status: completed ? "completed" : "partially_captured",
        completedAt: completed ? now : collectionRow.completedAt,
      })
      .where(
        and(
          eq(paymentCollection.id, collectionRow.id),
          eq(paymentCollection.storeId, storeId)
        )
      ),
    db
      .update(order)
      .set({
        status: sql`CASE
          WHEN ${order.status} IN ('canceled', 'archived') THEN ${order.status}
          WHEN ${completed ? 1 : 0} = 1 THEN 'completed'
          ELSE ${order.status}
        END`,
        paymentStatus: orderPaymentStatusSql(collectionRow.id),
      })
      .where(and(eq(order.id, orderId), eq(order.storeId, storeId))),
    buildOutboxEventStatement(db, {
      storeId,
      eventType: "payment.captured",
      aggregateType: "payment",
      aggregateId: paymentId,
      payload: {
        payment_id: paymentId,
        payment_collection_id: collectionRow.id,
        order_id: orderId,
        amount,
        fully_captured: completed,
      },
    }),
  ];

  const [firstStatement, ...restStatements] = statements;
  if (firstStatement) {
    await db.batch([firstStatement, ...restStatements]);
  }

  const [paymentRow] = await db
    .select()
    .from(payment)
    .where(and(eq(payment.id, paymentId), eq(payment.storeId, storeId)))
    .limit(1);
  const [captureRow] = await db
    .select()
    .from(capture)
    .where(and(eq(capture.id, captureId), eq(capture.storeId, storeId)))
    .limit(1);

  if (!paymentRow || !captureRow) {
    throw new CommerceError(
      "conflict",
      "Manual payment could not be recorded"
    );
  }

  return toManualPaymentResult(paymentRow, captureRow);
}

/**
 * Grows an order's payment collection so its amount covers the order total
 * after an edit. No payment session is created: the collection only carries
 * the new amount (and the derived status/order payment status).
 *
 * Call this after the confirm batch has written the new order lines, because
 * the order total is re-read from the database. Returns `null` when the order
 * has a non-positive total and no collection yet.
 */
export async function growPaymentCollectionToOrderTotalForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): Promise<PaymentCollectionDTO | null> {
  const orderDto = await getOrderById(db, storeId, orderId);
  const collectionRow = await findOrderCollectionRow(
    db,
    storeId,
    orderId,
    orderDto.cartId
  );

  if (!collectionRow) {
    if (orderDto.total <= 0) {
      return null;
    }
    return await createPaymentCollectionForStore(db, storeId, { orderId });
  }

  if (
    collectionRow.status === "canceled" ||
    collectionRow.status === "failed"
  ) {
    return await getPaymentCollectionForStore(db, storeId, collectionRow.id);
  }

  const floor = Math.max(
    collectionRow.authorizedAmount,
    collectionRow.capturedAmount
  );
  const nextAmount = Math.max(orderDto.total, floor);
  const shouldLinkOrder = collectionRow.orderId !== orderId;
  const shouldGrow = nextAmount > collectionRow.amount;

  if (!shouldLinkOrder && !shouldGrow) {
    return await getPaymentCollectionForStore(db, storeId, collectionRow.id);
  }

  const collectionPatch: {
    orderId?: string;
    amount?: number;
    status?: SQL;
  } = {};

  if (shouldLinkOrder) {
    collectionPatch.orderId = orderId;
  }
  if (shouldGrow) {
    collectionPatch.amount = nextAmount;
    // A paid collection that grew past its capture becomes partially
    // captured again; an unpaid one follows its authorization counters.
    collectionPatch.status = sql`CASE
      WHEN ${paymentCollection.capturedAmount} >= ${nextAmount} THEN 'completed'
      WHEN ${paymentCollection.capturedAmount} > 0 THEN 'partially_captured'
      WHEN ${paymentCollection.authorizedAmount} >= ${nextAmount} THEN 'authorized'
      WHEN ${paymentCollection.authorizedAmount} > 0 THEN 'partially_authorized'
      ELSE 'awaiting'
    END`;
  }

  await db.batch([
    db
      .update(paymentCollection)
      .set(collectionPatch)
      .where(
        and(
          eq(paymentCollection.id, collectionRow.id),
          eq(paymentCollection.storeId, storeId)
        )
      ),
    db
      .update(order)
      .set({
        paymentStatus: orderPaymentStatusSql(collectionRow.id),
      })
      .where(and(eq(order.id, orderId), eq(order.storeId, storeId))),
  ]);

  return await getPaymentCollectionForStore(db, storeId, collectionRow.id);
}
