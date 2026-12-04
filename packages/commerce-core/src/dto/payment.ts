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
    paymentId: row.paymentId,
    amount: row.amount,
    reference: row.reference ?? null,
    idempotencyKey: row.idempotencyKey ?? null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
  };
}

export function toRefundDTO(row: RefundRow): RefundDTO {
  return {
    id: row.id,
    paymentId: row.paymentId,
    amount: row.amount,
    reference: row.reference ?? null,
    idempotencyKey: row.idempotencyKey ?? null,
    status: row.status,
    error: row.error ?? null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
  };
}

export function toPaymentDTO(
  row: PaymentRow,
  captures: CaptureRow[] = [],
  refunds: RefundRow[] = []
): PaymentDTO {
  return {
    id: row.id,
    paymentCollectionId: row.paymentCollectionId,
    paymentSessionId: row.paymentSessionId ?? null,
    amount: row.amount,
    currencyCode: row.currencyCode,
    providerId: row.providerId,
    data: row.data ?? {},
    metadata: row.metadata ?? {},
    capturedAt: row.capturedAt ? row.capturedAt.toISOString() : null,
    canceledAt: row.canceledAt ? row.canceledAt.toISOString() : null,
    captures: captures.map(toCaptureDTO),
    refunds: refunds.map(toRefundDTO),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPaymentSessionDTO(
  row: PaymentSessionRow
): PaymentSessionDTO {
  return {
    id: row.id,
    paymentCollectionId: row.paymentCollectionId,
    currencyCode: row.currencyCode,
    amount: row.amount,
    providerId: row.providerId,
    data: row.data ?? {},
    context: row.context ?? {},
    status: row.status,
    authorizedAt: row.authorizedAt
      ? row.authorizedAt.toISOString()
      : null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPaymentCollectionDTO(
  row: PaymentCollectionRow,
  sessions: PaymentSessionRow[] = [],
  payments: PaymentDTO[] = []
): PaymentCollectionDTO {
  return {
    id: row.id,
    cartId: row.cartId ?? null,
    orderId: row.orderId ?? null,
    currencyCode: row.currencyCode,
    amount: row.amount,
    authorizedAmount: row.authorizedAmount,
    capturedAmount: row.capturedAmount,
    refundedAmount: row.refundedAmount,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    status: row.status,
    metadata: row.metadata ?? {},
    sessions: sessions.map(toPaymentSessionDTO),
    payments,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPaymentWebhookEventDTO(
  row: PaymentWebhookEventRow
): PaymentWebhookEventDTO {
  return {
    id: row.id,
    providerId: row.providerId,
    eventId: row.eventId,
    type: row.type ?? null,
    processedAt: row.processedAt ? row.processedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}
