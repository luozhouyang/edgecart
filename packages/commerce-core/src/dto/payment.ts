import type { InferSelectModel } from "drizzle-orm";
import type {
  CaptureDTO,
  PaymentCollectionDTO,
  PaymentDTO,
  PaymentSessionDTO,
  PaymentWebhookEventDTO,
  RefundDTO,
} from "@edgecart/contract";
import type {
  capture,
  payment,
  paymentCollection,
  paymentSession,
  paymentWebhookEvent,
  refund,
} from "../schemas/payment";


export type PaymentCollectionRow = InferSelectModel<
  typeof paymentCollection
>;
export type PaymentSessionRow = InferSelectModel<typeof paymentSession>;
export type PaymentRow = InferSelectModel<typeof payment>;
export type CaptureRow = InferSelectModel<typeof capture>;
export type RefundRow = InferSelectModel<typeof refund>;
export type PaymentWebhookEventRow = InferSelectModel<
  typeof paymentWebhookEvent
>;

export function toCaptureDTO(row: CaptureRow): CaptureDTO {
  return {
    id: row.id,
    payment_id: row.paymentId,
    amount: row.amount,
    reference: row.reference ?? null,
    idempotency_key: row.idempotencyKey ?? null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
  };
}

export function toRefundDTO(row: RefundRow): RefundDTO {
  return {
    id: row.id,
    payment_id: row.paymentId,
    amount: row.amount,
    reference: row.reference ?? null,
    idempotency_key: row.idempotencyKey ?? null,
    status: row.status,
    error: row.error ?? null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
  };
}

export function toPaymentDTO(
  row: PaymentRow,
  captures: CaptureRow[] = [],
  refunds: RefundRow[] = []
): PaymentDTO {
  return {
    id: row.id,
    payment_collection_id: row.paymentCollectionId,
    payment_session_id: row.paymentSessionId ?? null,
    amount: row.amount,
    currency_code: row.currencyCode,
    provider_id: row.providerId,
    data: row.data ?? {},
    metadata: row.metadata ?? {},
    captured_at: row.capturedAt ? row.capturedAt.toISOString() : null,
    canceled_at: row.canceledAt ? row.canceledAt.toISOString() : null,
    captures: captures.map(toCaptureDTO),
    refunds: refunds.map(toRefundDTO),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toPaymentSessionDTO(
  row: PaymentSessionRow
): PaymentSessionDTO {
  return {
    id: row.id,
    payment_collection_id: row.paymentCollectionId,
    currency_code: row.currencyCode,
    amount: row.amount,
    provider_id: row.providerId,
    data: row.data ?? {},
    context: row.context ?? {},
    status: row.status,
    authorized_at: row.authorizedAt
      ? row.authorizedAt.toISOString()
      : null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toPaymentCollectionDTO(
  row: PaymentCollectionRow,
  sessions: PaymentSessionRow[] = [],
  payments: PaymentDTO[] = []
): PaymentCollectionDTO {
  return {
    id: row.id,
    cart_id: row.cartId ?? null,
    order_id: row.orderId ?? null,
    currency_code: row.currencyCode,
    amount: row.amount,
    authorized_amount: row.authorizedAmount,
    captured_amount: row.capturedAmount,
    refunded_amount: row.refundedAmount,
    completed_at: row.completedAt ? row.completedAt.toISOString() : null,
    status: row.status,
    metadata: row.metadata ?? {},
    sessions: sessions.map(toPaymentSessionDTO),
    payments,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toPaymentWebhookEventDTO(
  row: PaymentWebhookEventRow
): PaymentWebhookEventDTO {
  return {
    id: row.id,
    provider_id: row.providerId,
    event_id: row.eventId,
    type: row.type ?? null,
    processed_at: row.processedAt ? row.processedAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
  };
}
