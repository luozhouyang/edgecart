import type { Metadata } from "../common/metadata";

export interface ChangeItemRequest {
  id?: string;
  quantity?: number;
  reason?: string;
  note?: string;
}

/** One `items[]` entry as accepted by the receive APIs. */
export interface ReceiveItemRequest {
  id?: string;
  quantity?: number;
  damaged_quantity?: number;
}

/** Raw body of `POST /orders/:id/returns`. */
export interface CreateReturnRequest {
  items?: ChangeItemRequest[];
  metadata?: Metadata;
}

/** Raw body of `POST /returns/:id/receive`. */
export interface ReceiveReturnRequest {
  items?: ReceiveItemRequest[];
}

/** Raw body of `POST /returns/:id/refund`. */
export interface RefundReturnRequest {
  amount?: number;
  payment_id?: string;
  idempotency_key?: string;
  metadata?: Metadata;
}

export interface CreateClaimRequest {
  items?: ChangeItemRequest[];
  type?: string;
  metadata?: Metadata;
}

/** Raw body of `POST /claims/:id/receive`. */
export interface ReceiveClaimRequest {
  items?: ReceiveItemRequest[];
}

/** Raw body of `POST /claims/:id/refund`. */
export interface RefundClaimRequest {
  amount?: number;
  payment_id?: string;
  idempotency_key?: string;
  metadata?: Metadata;
}

export interface AdditionalItemRequest {
  variant_id?: string;
  quantity?: number;
}

/** Raw body of `POST /orders/:id/exchanges`. */
export interface CreateExchangeRequest {
  return_items?: ChangeItemRequest[];
  additional_items?: AdditionalItemRequest[];
  metadata?: Metadata;
}

/** Raw body of `POST /exchanges/:id/receive`. */
export interface ReceiveExchangeRequest {
  items?: ReceiveItemRequest[];
}

/** Raw body of `POST /exchanges/:id/refund`. */
export interface RefundExchangeRequest {
  amount?: number;
  payment_id?: string;
  idempotency_key?: string;
  metadata?: Metadata;
}
