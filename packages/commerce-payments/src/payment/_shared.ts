import { paymentCollection, CommerceError, payment, order, manualPaymentProvider } from "@edgecart/commerce-core";
import type { CommerceDatabase, PaymentCollectionRow, PaymentRow, PaymentProviderOptions, PaymentProvider } from "@edgecart/commerce-core";
import { getOrderById } from "@edgecart/commerce-orders";
import type { OrderPaymentStatus } from "@edgecart/contract";
import type { Metadata, MetadataValue } from "@edgecart/contract";
import { and, eq, sql, isNull } from "drizzle-orm";
import type { SQL } from "drizzle-orm";


export const SUPPORTED_PAYMENT_PROVIDERS = ["manual", "stripe"] as const;

export function stringValue(value: MetadataValue): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function numberValue(value: MetadataValue): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

export function readObjectMetadata(object: Metadata): Metadata {
  const metadata = object.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    return metadata;
  }
  return {};
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

export async function getCollectionRow(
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

export async function getPaymentRow(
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
 * Derives the order payment status from the collection row as it exists when
 * the statement runs, so it is safe to place after counter updates in a batch.
 *
 * Mirrors `resolveInitialPaymentStatus` in commerce-orders: captured and
 * refunded counters are gross lifetime totals, so the net collected position
 * is `captured_amount - refunded_amount`. A refunded amount that has since
 * been re-collected (or an order that shrank below the net captured) reports
 * `captured` instead of being pinned to the refund history. Pass the order
 * total explicitly, because the collection amount is kept gross of refunds
 * after re-collection or growth.
 */
export function orderPaymentStatusSql(
  collectionId: string,
  orderTotal: number
): SQL<OrderPaymentStatus> {
  const effectiveAmount = sql`max(
    ${orderTotal},
    ${paymentCollection.authorizedAmount},
    ${paymentCollection.capturedAmount}
  )`;
  return sql<OrderPaymentStatus>`(
    SELECT CASE
      WHEN ${paymentCollection.capturedAmount} - ${paymentCollection.refundedAmount} > 0
        AND ${paymentCollection.capturedAmount} - ${paymentCollection.refundedAmount} >= ${orderTotal}
        THEN 'captured'
      WHEN ${paymentCollection.refundedAmount} > 0
        AND ${paymentCollection.refundedAmount} >= ${paymentCollection.capturedAmount}
        THEN 'refunded'
      WHEN ${paymentCollection.refundedAmount} > 0 THEN 'partially_refunded'
      WHEN ${effectiveAmount} > 0
        AND ${paymentCollection.capturedAmount} >= ${effectiveAmount}
        THEN 'captured'
      WHEN ${paymentCollection.capturedAmount} > 0 THEN 'partially_captured'
      WHEN ${effectiveAmount} > 0
        AND ${paymentCollection.authorizedAmount} >= ${effectiveAmount}
        THEN 'authorized'
      WHEN ${paymentCollection.authorizedAmount} > 0 THEN 'partially_authorized'
      ELSE 'not_paid'
    END
    FROM ${paymentCollection}
    WHERE ${paymentCollection.id} = ${collectionId}
  )`;
}

/**
 * Reads the order total used by the payment-status derivation. Soft-deleted
 * orders keep their row and totals so late payment webhooks still update the
 * status without throwing; a hard-missing order falls back to `0` because the
 * accompanying order UPDATE cannot match anyway.
 */
export async function getOrderTotalForPaymentStatus(
  db: CommerceDatabase,
  storeId: string,
  orderId: string | null
): Promise<number> {
  if (!orderId) {
    return 0;
  }
  try {
    return (
      await getOrderById(db, storeId, orderId, { withDeleted: true })
    ).total;
  } catch (error) {
    if (error instanceof CommerceError && error.type === "not_found") {
      return 0;
    }
    throw error;
  }
}

export async function resolveOrderId(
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
export async function paymentTargetIsTerminal(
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

function assertProvider(providerId: string): void {
  if (!SUPPORTED_PAYMENT_PROVIDERS.includes(providerId as never)) {
    throw new CommerceError(
      "invalid_data",
      `Unsupported payment provider: ${providerId}`
    );
  }
}

export function resolvePaymentProvider(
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
