import { PRODUCT_STATUSES } from "@edgecart/contract";
import type { ProductStatus } from "@edgecart/contract";

export function isProductStatus(value: string): value is ProductStatus {
  return PRODUCT_STATUSES.some((status) => status === value);
}
