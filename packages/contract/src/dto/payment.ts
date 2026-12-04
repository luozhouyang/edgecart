import type { Metadata } from "../common/metadata";
import type {
  PaymentCollectionStatus,
  PaymentSessionStatus,
  RefundStatus,
} from "./payment-status";

export interface CaptureDTO {
  id: string;
  payment_id: string;
  amount: number;
  reference: string | null;
  idempotency_key: string | null;
  metadata: Metadata;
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
  metadata: Metadata;
  created_at: string;
}

export interface PaymentDTO {
  id: string;
  payment_collection_id: string;
  payment_session_id: string | null;
  amount: number;
  currency_code: string;
  provider_id: string;
  data: Metadata;
  metadata: Metadata;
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
  data: Metadata;
  context: Metadata;
  status: PaymentSessionStatus;
  authorized_at: string | null;
  metadata: Metadata;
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
  metadata: Metadata;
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
