import type { Metadata } from "../common/metadata";
import type {
  PaymentCollectionStatus,
  PaymentSessionStatus,
  RefundStatus,
} from "./payment-status";

export interface CaptureDTO {
  id: string;
  paymentId: string;
  amount: number;
  reference: string | null;
  idempotencyKey: string | null;
  metadata: Metadata;
  createdAt: string;
}

export interface RefundDTO {
  id: string;
  paymentId: string;
  amount: number;
  reference: string | null;
  idempotencyKey: string | null;
  status: RefundStatus;
  error: string | null;
  metadata: Metadata;
  createdAt: string;
}

export interface PaymentDTO {
  id: string;
  paymentCollectionId: string;
  paymentSessionId: string | null;
  amount: number;
  currencyCode: string;
  providerId: string;
  data: Metadata;
  metadata: Metadata;
  capturedAt: string | null;
  canceledAt: string | null;
  captures: CaptureDTO[];
  refunds: RefundDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface PaymentSessionDTO {
  id: string;
  paymentCollectionId: string;
  currencyCode: string;
  amount: number;
  providerId: string;
  data: Metadata;
  context: Metadata;
  status: PaymentSessionStatus;
  authorizedAt: string | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentCollectionDTO {
  id: string;
  cartId: string | null;
  orderId: string | null;
  currencyCode: string;
  amount: number;
  authorizedAmount: number;
  capturedAmount: number;
  refundedAmount: number;
  completedAt: string | null;
  status: PaymentCollectionStatus;
  metadata: Metadata;
  sessions: PaymentSessionDTO[];
  payments: PaymentDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface PaymentWebhookEventDTO {
  id: string;
  providerId: string;
  eventId: string;
  type: string | null;
  processedAt: string | null;
  createdAt: string;
}
