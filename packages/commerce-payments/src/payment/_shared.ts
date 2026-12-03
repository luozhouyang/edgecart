import {
  paymentCollection,
  CommerceError,
  payment,
  order,
  manualPaymentProvider,
  optionalNumber,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  Metadata,
  MetadataValue,
  PaymentCollectionRow,
  PaymentRow,
  OrderPaymentStatus,
  PaymentProviderOptions,
  PaymentProvider,
} from "@edgecart/commerce-core";
import { and, eq, sql, isNull } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

export const SUPPORTED_PAYMENT_PROVIDERS = ["manual", "stripe"] as const;

/** Body fields shared by the money-movement endpoints. */
export interface AmountRequest {
  amount?: number;
}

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
 */
export function orderPaymentStatusSql(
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

export function parseAmountInput(
  input: AmountRequest,
  field: string
): number | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new CommerceError("invalid_data", "body must be an object");
  }
  const amount = optionalNumber(input, "amount");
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
