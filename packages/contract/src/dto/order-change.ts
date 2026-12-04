import type { Metadata } from "../common/metadata";

export interface OrderChangeActionDTO {
  id: string;
  order_change_id: string;
  action: string;
  reference: string | null;
  reference_id: string | null;
  amount: number | null;
  details: Metadata;
  created_at: string;
}

export interface OrderChangeDTO {
  id: string;
  order_id: string;
  type: string;
  status: string;
  version: number;
  requested_by: string | null;
  requested_at: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  declined_by: string | null;
  declined_at: string | null;
  canceled_by: string | null;
  canceled_at: string | null;
  metadata: Metadata;
  actions: OrderChangeActionDTO[];
  created_at: string;
  updated_at: string;
}

export interface OrderReturnItemDTO {
  id: string;
  return_id: string;
  item_id: string;
  quantity: number;
  received_quantity: number;
  damaged_quantity: number;
  reason: string | null;
  note: string | null;
  metadata: Metadata;
}

export interface OrderReturnDTO {
  id: string;
  order_id: string;
  order_change_id: string | null;
  status: string;
  refund_amount: number;
  items: OrderReturnItemDTO[];
  received_at: string | null;
  refunded_at: string | null;
  canceled_at: string | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}

export interface OrderClaimItemDTO {
  id: string;
  claim_id: string;
  item_id: string;
  quantity: number;
  received_quantity: number;
  damaged_quantity: number;
  reason: string | null;
  note: string | null;
  metadata: Metadata;
}

export interface OrderClaimDTO {
  id: string;
  order_id: string;
  order_change_id: string | null;
  type: string;
  status: string;
  refund_amount: number;
  items: OrderClaimItemDTO[];
  received_at: string | null;
  refunded_at: string | null;
  canceled_at: string | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}

export interface OrderExchangeItemDTO {
  id: string;
  exchange_id: string;
  type: string;
  item_id: string | null;
  variant_id: string | null;
  quantity: number;
  received_quantity: number;
  damaged_quantity: number;
  metadata: Metadata;
}

export interface OrderExchangeDTO {
  id: string;
  order_id: string;
  order_change_id: string | null;
  status: string;
  refund_amount: number;
  return_items: OrderExchangeItemDTO[];
  additional_items: OrderExchangeItemDTO[];
  received_at: string | null;
  refunded_at: string | null;
  canceled_at: string | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}
