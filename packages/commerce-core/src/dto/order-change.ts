import type { InferSelectModel } from "drizzle-orm";
import type {
  OrderChangeActionDTO,
  OrderChangeDTO,
  OrderClaimDTO,
  OrderClaimItemDTO,
  OrderExchangeDTO,
  OrderExchangeItemDTO,
  OrderReturnDTO,
  OrderReturnItemDTO,
} from "@edgecart/contract";
import type {
  orderChange,
  orderChangeAction,
  orderClaim,
  orderClaimItem,
  orderExchange,
  orderExchangeItem,
  orderReturn,
  orderReturnItem,
} from "../schemas/order-change";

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

export function toOrderChangeActionDTO(
  row: OrderChangeActionRow
): OrderChangeActionDTO {
  return {
    id: row.id,
    orderChangeId: row.orderChangeId,
    action: row.action,
    reference: row.reference ?? null,
    referenceId: row.referenceId ?? null,
    amount: row.amount ?? null,
    details: row.details ?? {},
    createdAt: row.createdAt.toISOString(),
  };
}

export function toOrderChangeDTO(
  row: OrderChangeRow,
  actions: OrderChangeActionRow[] = []
): OrderChangeDTO {
  return {
    id: row.id,
    orderId: row.orderId,
    cartId: row.cartId ?? null,
    type: row.type,
    status: row.status,
    version: row.version,
    requestedBy: row.requestedBy ?? null,
    requestedAt: toIso(row.requestedAt),
    confirmedBy: row.confirmedBy ?? null,
    confirmedAt: toIso(row.confirmedAt),
    declinedBy: row.declinedBy ?? null,
    declinedAt: toIso(row.declinedAt),
    canceledBy: row.canceledBy ?? null,
    canceledAt: toIso(row.canceledAt),
    metadata: row.metadata ?? {},
    actions: actions.map(toOrderChangeActionDTO),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toOrderReturnItemDTO(
  row: OrderReturnItemRow
): OrderReturnItemDTO {
  return {
    id: row.id,
    returnId: row.returnId,
    itemId: row.itemId,
    quantity: row.quantity,
    receivedQuantity: row.receivedQuantity,
    damagedQuantity: row.damagedQuantity,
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
    orderId: row.orderId,
    orderChangeId: row.orderChangeId ?? null,
    status: row.status,
    refundAmount: row.refundAmount,
    items: items.map(toOrderReturnItemDTO),
    receivedAt: toIso(row.receivedAt),
    refundedAt: toIso(row.refundedAt),
    canceledAt: toIso(row.canceledAt),
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toOrderClaimItemDTO(
  row: OrderClaimItemRow
): OrderClaimItemDTO {
  return {
    id: row.id,
    claimId: row.claimId,
    itemId: row.itemId,
    quantity: row.quantity,
    receivedQuantity: row.receivedQuantity,
    damagedQuantity: row.damagedQuantity,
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
    orderId: row.orderId,
    orderChangeId: row.orderChangeId ?? null,
    type: row.type,
    status: row.status,
    refundAmount: row.refundAmount,
    items: items.map(toOrderClaimItemDTO),
    receivedAt: toIso(row.receivedAt),
    refundedAt: toIso(row.refundedAt),
    canceledAt: toIso(row.canceledAt),
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toOrderExchangeItemDTO(
  row: OrderExchangeItemRow
): OrderExchangeItemDTO {
  return {
    id: row.id,
    exchangeId: row.exchangeId,
    type: row.type,
    itemId: row.itemId ?? null,
    variantId: row.variantId ?? null,
    quantity: row.quantity,
    receivedQuantity: row.receivedQuantity,
    damagedQuantity: row.damagedQuantity,
    metadata: row.metadata ?? {},
  };
}

export function toOrderExchangeDTO(
  row: OrderExchangeRow,
  items: OrderExchangeItemRow[]
): OrderExchangeDTO {
  return {
    id: row.id,
    orderId: row.orderId,
    orderChangeId: row.orderChangeId ?? null,
    status: row.status,
    refundAmount: row.refundAmount,
    returnItems: items
      .filter((item) => item.type === "return")
      .map(toOrderExchangeItemDTO),
    additionalItems: items
      .filter((item) => item.type === "add")
      .map(toOrderExchangeItemDTO),
    receivedAt: toIso(row.receivedAt),
    refundedAt: toIso(row.refundedAt),
    canceledAt: toIso(row.canceledAt),
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}
