import type { Metadata } from "../common/metadata";

export interface OrderChangeActionDTO {
  id: string;
  orderChangeId: string;
  action: string;
  reference: string | null;
  referenceId: string | null;
  amount: number | null;
  details: Metadata;
  createdAt: string;
}

export interface OrderChangeDTO {
  id: string;
  orderId: string;
  /** Working cart of an in-progress edit; null for other change types. */
  cartId: string | null;
  type: string;
  status: string;
  version: number;
  requestedBy: string | null;
  requestedAt: string | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  declinedBy: string | null;
  declinedAt: string | null;
  canceledBy: string | null;
  canceledAt: string | null;
  metadata: Metadata;
  actions: OrderChangeActionDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface OrderReturnItemDTO {
  id: string;
  returnId: string;
  itemId: string;
  quantity: number;
  receivedQuantity: number;
  damagedQuantity: number;
  reason: string | null;
  note: string | null;
  metadata: Metadata;
}

export interface OrderReturnDTO {
  id: string;
  orderId: string;
  orderChangeId: string | null;
  status: string;
  refundAmount: number;
  items: OrderReturnItemDTO[];
  receivedAt: string | null;
  refundedAt: string | null;
  canceledAt: string | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface OrderClaimItemDTO {
  id: string;
  claimId: string;
  itemId: string;
  quantity: number;
  receivedQuantity: number;
  damagedQuantity: number;
  reason: string | null;
  note: string | null;
  metadata: Metadata;
}

export interface OrderClaimDTO {
  id: string;
  orderId: string;
  orderChangeId: string | null;
  type: string;
  status: string;
  refundAmount: number;
  items: OrderClaimItemDTO[];
  receivedAt: string | null;
  refundedAt: string | null;
  canceledAt: string | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface OrderExchangeItemDTO {
  id: string;
  exchangeId: string;
  type: string;
  itemId: string | null;
  variantId: string | null;
  quantity: number;
  receivedQuantity: number;
  damagedQuantity: number;
  metadata: Metadata;
}

export interface OrderExchangeDTO {
  id: string;
  orderId: string;
  orderChangeId: string | null;
  status: string;
  refundAmount: number;
  returnItems: OrderExchangeItemDTO[];
  additionalItems: OrderExchangeItemDTO[];
  receivedAt: string | null;
  refundedAt: string | null;
  canceledAt: string | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}
