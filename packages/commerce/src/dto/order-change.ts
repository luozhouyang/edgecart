import type { InferSelectModel } from "drizzle-orm";
import type {
  orderChange,
  orderChangeAction,
  orderClaim,
  orderClaimItem,
  orderExchange,
  orderExchangeItem,
  orderReturn,
  orderReturnItem,
} from "../schema/order-change";

export type OrderChangeRow = InferSelectModel<typeof orderChange>;
export type OrderChangeActionRow = InferSelectModel<
  typeof orderChangeAction
>;
export type OrderReturnRow = InferSelectModel<typeof orderReturn>;
export type OrderReturnItemRow = InferSelectModel<typeof orderReturnItem>;
export type OrderClaimRow = InferSelectModel<typeof orderClaim>;
export type OrderClaimItemRow = InferSelectModel<typeof orderClaimItem>;
export type OrderExchangeRow = InferSelectModel<typeof orderExchange>;
export type OrderExchangeItemRow = InferSelectModel<
  typeof orderExchangeItem
>;

export interface OrderChangeActionDTO {
  id: string;
  order_change_id: string;
  action: string;
  reference: string | null;
  reference_id: string | null;
  amount: number | null;
  details: Record<string, unknown>;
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
  metadata: Record<string, unknown>;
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
  metadata: Record<string, unknown>;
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
  metadata: Record<string, unknown>;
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
  metadata: Record<string, unknown>;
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
  metadata: Record<string, unknown>;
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
  metadata: Record<string, unknown>;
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
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export function toOrderChangeActionDTO(
  row: OrderChangeActionRow
): OrderChangeActionDTO {
  return {
    id: row.id,
    order_change_id: row.orderChangeId,
    action: row.action,
    reference: row.reference ?? null,
    reference_id: row.referenceId ?? null,
    amount: row.amount ?? null,
    details: row.details ?? {},
    created_at: row.createdAt.toISOString(),
  };
}

export function toOrderChangeDTO(
  row: OrderChangeRow,
  actions: OrderChangeActionRow[] = []
): OrderChangeDTO {
  return {
    id: row.id,
    order_id: row.orderId,
    type: row.type,
    status: row.status,
    version: row.version,
    requested_by: row.requestedBy ?? null,
    requested_at: toIso(row.requestedAt),
    confirmed_by: row.confirmedBy ?? null,
    confirmed_at: toIso(row.confirmedAt),
    declined_by: row.declinedBy ?? null,
    declined_at: toIso(row.declinedAt),
    canceled_by: row.canceledBy ?? null,
    canceled_at: toIso(row.canceledAt),
    metadata: row.metadata ?? {},
    actions: actions.map(toOrderChangeActionDTO),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toOrderReturnItemDTO(
  row: OrderReturnItemRow
): OrderReturnItemDTO {
  return {
    id: row.id,
    return_id: row.returnId,
    item_id: row.itemId,
    quantity: row.quantity,
    received_quantity: row.receivedQuantity,
    damaged_quantity: row.damagedQuantity,
    reason: row.reason ?? null,
    note: row.note ?? null,
    metadata: row.metadata ?? {},
  };
}

export function toOrderReturnDTO(
  row: OrderReturnRow,
  items: OrderReturnItemRow[]
): OrderReturnDTO {
  return {
    id: row.id,
    order_id: row.orderId,
    order_change_id: row.orderChangeId ?? null,
    status: row.status,
    refund_amount: row.refundAmount,
    items: items.map(toOrderReturnItemDTO),
    received_at: toIso(row.receivedAt),
    refunded_at: toIso(row.refundedAt),
    canceled_at: toIso(row.canceledAt),
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toOrderClaimItemDTO(
  row: OrderClaimItemRow
): OrderClaimItemDTO {
  return {
    id: row.id,
    claim_id: row.claimId,
    item_id: row.itemId,
    quantity: row.quantity,
    received_quantity: row.receivedQuantity,
    damaged_quantity: row.damagedQuantity,
    reason: row.reason ?? null,
    note: row.note ?? null,
    metadata: row.metadata ?? {},
  };
}

export function toOrderClaimDTO(
  row: OrderClaimRow,
  items: OrderClaimItemRow[]
): OrderClaimDTO {
  return {
    id: row.id,
    order_id: row.orderId,
    order_change_id: row.orderChangeId ?? null,
    type: row.type,
    status: row.status,
    refund_amount: row.refundAmount,
    items: items.map(toOrderClaimItemDTO),
    received_at: toIso(row.receivedAt),
    refunded_at: toIso(row.refundedAt),
    canceled_at: toIso(row.canceledAt),
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toOrderExchangeItemDTO(
  row: OrderExchangeItemRow
): OrderExchangeItemDTO {
  return {
    id: row.id,
    exchange_id: row.exchangeId,
    type: row.type,
    item_id: row.itemId ?? null,
    variant_id: row.variantId ?? null,
    quantity: row.quantity,
    received_quantity: row.receivedQuantity,
    damaged_quantity: row.damagedQuantity,
    metadata: row.metadata ?? {},
  };
}

export function toOrderExchangeDTO(
  row: OrderExchangeRow,
  items: OrderExchangeItemRow[]
): OrderExchangeDTO {
  return {
    id: row.id,
    order_id: row.orderId,
    order_change_id: row.orderChangeId ?? null,
    status: row.status,
    refund_amount: row.refundAmount,
    return_items: items
      .filter((item) => item.type === "return")
      .map(toOrderExchangeItemDTO),
    additional_items: items
      .filter((item) => item.type === "add")
      .map(toOrderExchangeItemDTO),
    received_at: toIso(row.receivedAt),
    refunded_at: toIso(row.refundedAt),
    canceled_at: toIso(row.canceledAt),
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}
