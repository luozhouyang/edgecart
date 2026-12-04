import { ORDER_STATUSES } from "@edgecart/contract";
import type { OrderStatus } from "@edgecart/contract";

export function isOrderStatus(value: string): value is OrderStatus {
  return ORDER_STATUSES.some((status) => status === value);
}
