import type { InferSelectModel } from "drizzle-orm";
import type {
  capture,
  payment,
  paymentCollection,
  paymentSession,
  paymentWebhookEvent,
  refund,
} from "../schema/payment";
import type {
  PaymentCollectionStatus,
  PaymentSessionStatus,
  RefundStatus,
} from "../schema/payment";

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

export interface CaptureDTO {
  id: string;
  payment_id: string;
  amount: number;
  reference: string | null;
  idempotency_key: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface RefundDTO {
  id: string;
  payment_id: string;
  amount: number;
  reference: string | null;
  idempotency_key: string | null;
  status: RefundStatus;
  error: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface PaymentDTO {
  id: string;
  payment_collection_id: string;
  payment_session_id: string | null;
  amount: number;
  currency_code: string;
  provider_id: string;
  data: Record<string, unknown>;
  metadata: Record<string, unknown>;
  captured_at: string | null;
  canceled_at: string | null;
  captures: CaptureDTO[];
  refunds: RefundDTO[];
  created_at: string;
  updated_at: string;
}

export interface PaymentSessionDTO {
  id: string;
  payment_collection_id: string;
  currency_code: string;
  amount: number;
  provider_id: string;
  data: Record<string, unknown>;
  context: Record<string, unknown>;
  status: PaymentSessionStatus;
  authorized_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface PaymentCollectionDTO {
  id: string;
  cart_id: string | null;
  order_id: string | null;
  currency_code: string;
  amount: number;
  authorized_amount: number;
  captured_amount: number;
  refunded_amount: number;
  completed_at: string | null;
  status: PaymentCollectionStatus;
  metadata: Record<string, unknown>;
  sessions: PaymentSessionDTO[];
  payments: PaymentDTO[];
  created_at: string;
  updated_at: string;
}

export interface PaymentWebhookEventDTO {
  id: string;
  provider_id: string;
  event_id: string;
  type: string | null;
  processed_at: string | null;
  created_at: string;
}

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
