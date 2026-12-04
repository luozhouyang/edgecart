import type { ProviderData } from "../common/data";
import type { Metadata } from "../common/metadata";

/** Body fields shared by the money-movement endpoints. */
export interface AmountRequest {
  amount?: number;
}

export interface CapturePaymentRequest extends AmountRequest {
  idempotencyKey?: string;
}

export interface RefundPaymentRequest extends AmountRequest {
  idempotencyKey?: string;
  metadata?: Metadata;
}

export interface CreatePaymentCollectionRequest {
  cartId?: string;
  orderId?: string;
  metadata?: Metadata;
}

export interface CreatePaymentSessionRequest {
  providerId?: string;
  data?: ProviderData;
  context?: ProviderData;
  metadata?: Metadata;
}
