import type { ProviderData } from "../common/data";
import type { Metadata } from "../common/metadata";

/** Body fields shared by the money-movement endpoints. */
export interface AmountRequest {
  amount?: number;
}

export interface CapturePaymentRequest extends AmountRequest {
  idempotency_key?: string;
}

export interface RefundPaymentRequest extends AmountRequest {
  idempotency_key?: string;
  metadata?: Metadata;
}

export interface CreatePaymentCollectionRequest {
  cart_id?: string;
  order_id?: string;
  metadata?: Metadata;
}

export interface CreatePaymentSessionRequest {
  provider_id?: string;
  data?: ProviderData;
  context?: ProviderData;
  metadata?: Metadata;
}
