import {
  capture,
  CommerceError,
  errorMatchesConstraint,
  ID_PREFIX,
  newId,
  order,
  outboxEvent,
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
  OrderPaymentStatus,
  PaymentCollectionDTO,
  PaymentDTO,
} from "@edgecart/contract";
import { getOrderById } from "@edgecart/commerce-orders";
import {
  isGiftCardOrderMissingError,
  issueGiftCardsForOrder,
} from "../gift-card/issuance";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  createPaymentCollectionForStore,
  getPaymentCollectionForStore,
} from "./sessions";

export const MANUAL_PAYMENT_PROVIDER_ID = "manual";

/**
 * Orders that can still receive money. Canceled, archived, draft and
 * requires_action orders are rejected at read time and again at write time.
 */
export const MANUAL_PAYMENT_ORDER_STATUSES = ["pending", "completed"] as const;

export interface RecordManualPaymentInput {
  /** Integer minor units. */
  amount: number;
  /** Replays the earlier manual capture instead of charging twice. */
  idempotencyKey?: string | null;
}

export interface RecordManualPaymentOptions {
  /**
   * Test seam: runs after the guards and before the conditional write, so a
   * test can cancel/archive the order in the window the race covers.
   */
  beforeWrite?: () => Promise<void> | void;
  /**
   * Enables the recoverable code copy on gift cards issued by a purchase that
   * this payment completes. Without it the cards keep the hash-only form.
   */
  giftCardEncryptionKey?: string | null;
  /** Rotation predecessors accepted for decrypt/reveal (never used to write). */
  giftCardPreviousEncryptionKeys?: string[] | null;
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
 * Order payment status after a manual collection, measured net of refunds and
 * against the order total. The shared derivation prioritizes refund history,
 * which leaves an order `partially_refunded` after the refunded amount is
 * collected again: re-collection grows gross captures beyond the order total,
 * so net captured is the only basis that can report `captured`.
 */
function manualOrderPaymentStatusSql(
  collectionId: string,
  orderTotal: number
): SQL<OrderPaymentStatus> {
  return sql<OrderPaymentStatus>`(
    SELECT CASE
      WHEN captured_amount - refunded_amount >= ${orderTotal} THEN 'captured'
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

/**
 * Derives stable ids from the replay key. Two concurrent requests that pass
 * the read-side lookup still collide on the payment primary key inside the
 * batch, so at most one of them can commit the row.
 */
async function deterministicManualIds(
  collectionId: string,
  idempotencyKey: string
): Promise<{ paymentId: string; captureId: string }> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${collectionId}\u0000${idempotencyKey}`)
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

  return {
    paymentId: `${ID_PREFIX.payment}_m${hex.slice(0, 24)}`,
    captureId: `${ID_PREFIX.capture}_m${hex.slice(24, 48)}`,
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
 * a fully captured manual payment. The order's collection is aligned with
 * the order total first so a later edit cannot leave the paid amount short.
 *
 * Idempotent when `idempotencyKey` is supplied: a replay returns the first
 * payment/capture pair without touching the collection counters.
 */
export async function recordManualPaymentForStore(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  input: RecordManualPaymentInput,
  options: RecordManualPaymentOptions = {}
): Promise<ManualPaymentResult> {
  const amount = input.amount;
  if (!Number.isSafeInteger(amount) || amount <= 0) {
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

  // Every success path runs this: a retry after a failed issuance replays the
  // same capture and still reaches issuance, which skips existing units.
  const finalize = async (
    result: ManualPaymentResult
  ): Promise<ManualPaymentResult> => {
    try {
      await issueGiftCardsForOrder(db, storeId, orderId, {
        encryptionKey: options.giftCardEncryptionKey ?? null,
        previousEncryptionKeys: options.giftCardPreviousEncryptionKeys ?? [],
      });
    } catch (error) {
      if (isGiftCardOrderMissingError(error)) {
        // A deleted order has nothing to issue; the manual capture itself is
        // already committed and an idempotent replay must still succeed.
        console.error(
          `[gift-cards] skipping issuance for deleted order ${orderId} after a manual payment`
        );
      } else {
        throw error;
      }
    }
    return result;
  };

  let collectionRow = await findOrderCollectionRow(
    db,
    storeId,
    orderId,
    orderDto.cartId
  );

  // A replay must win over later state checks: the retry is the same intent
  // that already moved the money, even if the order changed since.
  if (collectionRow && idempotencyKey) {
    const replayed = await findManualCaptureByKey(
      db,
      storeId,
      collectionRow.id,
      idempotencyKey
    );
    if (replayed) {
      return await finalize(replayed);
    }
  }

  if (
    !(MANUAL_PAYMENT_ORDER_STATUSES as readonly string[]).includes(
      orderDto.status
    )
  ) {
    throw new CommerceError("conflict", `Order is ${orderDto.status}`);
  }

  if (!collectionRow) {
    // Validate before creating a collection so a rejected request leaves no
    // empty collection behind.
    if (orderDto.total <= 0) {
      throw new CommerceError(
        "invalid_data",
        "Order total must be greater than zero"
      );
    }
    if (amount > orderDto.total) {
      throw new CommerceError(
        "invalid_data",
        `amount must be between 1 and ${orderDto.total}`
      );
    }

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

  if (orderDto.total <= 0) {
    throw new CommerceError(
      "invalid_data",
      "Order total must be greater than zero"
    );
  }
  // A completed collection stays payable when money has since been
  // refunded: the refund re-opens the order's refundable balance even though
  // the gross counters still show the collection as completed offline.
  if (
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

  // Refunds reduce what has actually been collected, so the order can be
  // collected again up to the net captured position. Without this, a refunded
  // amount could never be re-collected offline.
  const orderRemaining = Math.max(
    orderDto.total -
      (collectionRow.capturedAmount - collectionRow.refundedAmount),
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

  // Align the collection with what the order actually owes, gross of past
  // refunds: re-collecting a refunded amount adds to the captured counter, so
  // the collection amount must cover both the order total and every refund
  // (otherwise the counters guard rejects authorized_amount > amount). The
  // authorized and captured increments are never reduced: the collection must
  // not claim less money than was already taken.
  const nextAmount = Math.max(
    orderDto.total + collectionRow.refundedAmount,
    collectionRow.authorizedAmount + amount,
    collectionRow.capturedAmount + amount
  );
  const now = new Date();
  const { paymentId, captureId } = idempotencyKey
    ? await deterministicManualIds(collectionRow.id, idempotencyKey)
    : {
        paymentId: newId(ID_PREFIX.payment),
        captureId: newId(ID_PREFIX.capture),
      };

  // Let a test (or a future caller) interleave a state change in the window
  // between the read-side guards and the conditional write.
  await options.beforeWrite?.();

  // All state derives from the live row inside the batch, never from the
  // pre-read: two partial payments that together cover the total must end
  // completed even though neither one did on its own.
  const capturedAfterSql = sql`${paymentCollection.capturedAmount} + ${amount}`;
  // Every money write also checks that the order is still payable. D1 batches
  // do not abort on zero rows, so the inserts themselves are conditional and
  // the post-batch check below rejects the request when nothing was written.
  const payableOrderStatusList = sql.join(
    MANUAL_PAYMENT_ORDER_STATUSES.map((status) => sql`${status}`),
    sql`, `
  );
  const payableOrderExists = sql`EXISTS (
    SELECT 1 FROM ${order}
    WHERE ${order.id} = ${orderId}
      AND ${order.storeId} = ${storeId}
      AND ${order.status} IN (${payableOrderStatusList})
  )`;
  const statements: BatchItem<"sqlite">[] = [
    // Grow/align the amount before inserting the payment: the payment amount
    // trigger checks the collection amount as it exists at insert time.
    db
      .update(paymentCollection)
      .set({
        orderId,
        amount: nextAmount,
        authorizedAmount: sql`${paymentCollection.authorizedAmount} + ${amount}`,
        capturedAmount: capturedAfterSql,
        status: sql`CASE
          WHEN ${capturedAfterSql} >= ${nextAmount}
          THEN 'completed'
          ELSE 'partially_captured'
        END`,
        completedAt: sql`CASE
          WHEN ${capturedAfterSql} >= ${nextAmount}
          THEN ${now.getTime()}
          ELSE ${paymentCollection.completedAt}
        END`,
      })
      .where(
        and(
          eq(paymentCollection.id, collectionRow.id),
          eq(paymentCollection.storeId, storeId),
          payableOrderExists
        )
      ),
    // Raw SELECT keeps the insert conditional on the order row. SQLite
    // requires every column to be supplied in table order when INSERT ...
    // SELECT omits a column list, so the optional columns are explicit.
    db.insert(payment).select(sql`
      SELECT
        ${paymentId},
        ${storeId},
        ${collectionRow.id},
        NULL,
        ${amount},
        ${collectionRow.currencyCode},
        ${MANUAL_PAYMENT_PROVIDER_ID},
        ${JSON.stringify({
          provider: MANUAL_PAYMENT_PROVIDER_ID,
          authorized: true,
          captured: true,
        })},
        ${JSON.stringify({ source: "admin_manual" })},
        ${now.getTime()},
        NULL,
        ${now.getTime()},
        ${now.getTime()}
      FROM ${order}
      WHERE ${order.id} = ${orderId}
        AND ${order.storeId} = ${storeId}
        AND ${order.status} IN (${payableOrderStatusList})
    `),
    db.insert(capture).select(sql`
      SELECT
        ${captureId},
        ${storeId},
        ${paymentId},
        ${amount},
        ${captureId},
        ${idempotencyKey},
        ${JSON.stringify({
          provider: MANUAL_PAYMENT_PROVIDER_ID,
          source: "manual",
        })},
        ${now.getTime()},
        ${now.getTime()}
      FROM ${payment}
      WHERE ${payment.id} = ${paymentId}
        AND ${payment.storeId} = ${storeId}
    `),
    db
      .update(order)
      .set({
        status: sql`CASE
          WHEN ${order.status} IN ('canceled', 'archived') THEN ${order.status}
          WHEN (SELECT ${paymentCollection.capturedAmount} >= ${paymentCollection.amount}
                FROM ${paymentCollection} WHERE ${paymentCollection.id} = ${collectionRow.id})
          THEN 'completed'
          ELSE ${order.status}
        END`,
        paymentStatus: manualOrderPaymentStatusSql(
          collectionRow.id,
          orderDto.total
        ),
      })
      .where(
        and(
          eq(order.id, orderId),
          eq(order.storeId, storeId),
          inArray(order.status, MANUAL_PAYMENT_ORDER_STATUSES)
        )
      ),
    db.insert(outboxEvent).select(sql`
      SELECT
        ${newId(ID_PREFIX.outboxEvent)},
        ${storeId},
        ${"payment.captured"},
        ${"payment"},
        ${paymentId},
        json_object(
          'payment_id', ${paymentId},
          'payment_collection_id', ${collectionRow.id},
          'order_id', ${orderId},
          'amount', ${amount},
          -- Read the collection after the counter update in this same batch,
          -- so the flag describes the committed state, not a stale pre-read.
          'fully_captured', CASE
            WHEN (SELECT ${paymentCollection.capturedAmount} >= ${paymentCollection.amount}
                  FROM ${paymentCollection}
                  WHERE ${paymentCollection.id} = ${collectionRow.id})
            THEN json('true')
            ELSE json('false')
          END
        ),
        'pending',
        0,
        ${now.getTime()},
        NULL,
        NULL,
        NULL,
        ${now.getTime()},
        ${now.getTime()}
      FROM ${payment}
      WHERE ${payment.id} = ${paymentId}
        AND ${payment.storeId} = ${storeId}
    `),
  ];

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    // A concurrent request with the same key can lose on the deterministic
    // payment id (or the payment/collection amount triggers that run before
    // the unique check). If its capture is now visible, replay it.
    if (idempotencyKey) {
      const replayed = await findManualCaptureByKey(
        db,
        storeId,
        collectionRow.id,
        idempotencyKey
      );
      if (replayed) {
        return await finalize(replayed);
      }
    }
    // Two different-key payments can pass the read-side remaining check and
    // then collide on the collection/payment amount triggers. That is a lost
    // optimistic race, not an internal failure: report it like the read-side
    // overpay rejection instead of leaking a SQLite error.
    if (errorMatchesConstraint(error, "payment_amount_exceeded")) {
      throw new CommerceError(
        "conflict",
        "Payment amount exceeds the collection balance"
      );
    }
    throw error;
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
    // The payable-order predicate skipped every write: a concurrent cancel or
    // archive committed after the read-side guards.
    throw new CommerceError("conflict", "Order is no longer payable");
  }

  return await finalize(toManualPaymentResult(paymentRow, captureRow));
}

/**
 * Grows an order's payment collection so its amount covers the order total
 * after an edit. No payment session is created: the collection only carries
 * the new amount (and the derived status/order payment status).
 *
 * Call this after the confirm batch has written the new order lines, because
 * the order total is re-read from the database. Returns `null` when the order
 * has a non-positive total and no collection yet.
 *
 * Task 8 must call this from the HTTP layer (`server/order-edits.ts`):
 * commerce-orders cannot import commerce-payments without creating a package
 * cycle.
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
  // The collection amount is gross of past refunds: re-collecting a refunded
  // amount adds to captured without reducing refunded, so the target must
  // cover the refunds as well as the new total.
  const nextAmount = Math.max(
    orderDto.total + collectionRow.refundedAmount,
    floor
  );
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
    // captured again; a never-paid collection keeps the schema default.
    collectionPatch.status = sql`CASE
      WHEN ${paymentCollection.capturedAmount} >= ${nextAmount} THEN 'completed'
      WHEN ${paymentCollection.capturedAmount} > 0 THEN 'partially_captured'
      WHEN ${paymentCollection.authorizedAmount} >= ${nextAmount} THEN 'authorized'
      WHEN ${paymentCollection.authorizedAmount} > 0 THEN 'partially_authorized'
      ELSE 'not_paid'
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
        paymentStatus: manualOrderPaymentStatusSql(
          collectionRow.id,
          orderDto.total
        ),
      })
      .where(and(eq(order.id, orderId), eq(order.storeId, storeId))),
  ]);

  return await getPaymentCollectionForStore(db, storeId, collectionRow.id);
}
