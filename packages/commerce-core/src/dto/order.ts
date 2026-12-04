import type { InferSelectModel } from "drizzle-orm";
import type {
  LineTotals,
  OrderAddressDTO,
  OrderAdjustmentDTO,
  OrderDTO,
  OrderLineItemDTO,
  OrderShippingMethodDTO,
  OrderSummaryDTO,
  OrderTaxLineDTO,
  OrderTotalsDTO,
} from "@edgecart/contract";
import type {
  order,
  orderAddress,
  orderItem,
  orderLineItem,
  orderLineItemAdjustment,
  orderLineItemTaxLine,
  orderShippingMethod,
  orderShippingMethodAdjustment,
  orderShippingMethodTaxLine,
  orderSummary,
} from "../schemas/order";


export type OrderRow = InferSelectModel<typeof order>;
export type OrderAddressRow = InferSelectModel<typeof orderAddress>;
export type OrderLineItemRow = InferSelectModel<typeof orderLineItem>;
export type OrderItemRow = InferSelectModel<typeof orderItem>;
export type OrderSummaryRow = InferSelectModel<typeof orderSummary>;
export type OrderShippingMethodRow = InferSelectModel<
  typeof orderShippingMethod
>;
export type OrderLineItemAdjustmentRow = InferSelectModel<
  typeof orderLineItemAdjustment
>;
export type OrderLineItemTaxLineRow = InferSelectModel<
  typeof orderLineItemTaxLine
>;
export type OrderShippingMethodAdjustmentRow = InferSelectModel<
  typeof orderShippingMethodAdjustment
>;
export type OrderShippingMethodTaxLineRow = InferSelectModel<
  typeof orderShippingMethodTaxLine
>;

export function toOrderAddressDTO(row: OrderAddressRow): OrderAddressDTO {
  return {
    id: row.id,
    customerId: row.customerId ?? null,
    company: row.company ?? null,
    firstName: row.firstName ?? null,
    lastName: row.lastName ?? null,
    address1: row.address1 ?? null,
    address2: row.address2 ?? null,
    city: row.city ?? null,
    countryCode: row.countryCode ?? null,
    province: row.province ?? null,
    postalCode: row.postalCode ?? null,
    phone: row.phone ?? null,
    metadata: row.metadata ?? {},
  };
}

export function toOrderAdjustmentDTO(
  row: OrderLineItemAdjustmentRow | OrderShippingMethodAdjustmentRow
): OrderAdjustmentDTO {
  return {
    id: row.id,
    code: row.code ?? null,
    promotionId: row.promotionId ?? null,
    amount: row.amount,
    isTaxInclusive: row.isTaxInclusive,
    description: row.description ?? null,
    providerId: row.providerId ?? null,
  };
}

export function toOrderTaxLineDTO(
  row: OrderLineItemTaxLineRow | OrderShippingMethodTaxLineRow
): OrderTaxLineDTO {
  return {
    id: row.id,
    description: row.description ?? null,
    code: row.code ?? null,
    rate: row.rate,
    providerId: row.providerId ?? null,
    taxRateId: row.taxRateId ?? null,
  };
}

export function toOrderLineItemDTO(
  row: OrderLineItemRow,
  version: number,
  totals: LineTotals,
  adjustments: OrderLineItemAdjustmentRow[] = [],
  taxLines: OrderLineItemTaxLineRow[] = [],
  quantities: Partial<
    Pick<
      OrderItemRow,
      | "fulfilledQuantity"
      | "shippedQuantity"
      | "deliveredQuantity"
      | "returnRequestedQuantity"
      | "returnReceivedQuantity"
      | "returnDismissedQuantity"
      | "writtenOffQuantity"
    >
  > = {}
): OrderLineItemDTO {
  return {
    id: row.id,
    orderId: row.orderId,
    version,
    title: row.title,
    subtitle: row.subtitle ?? null,
    thumbnail: row.thumbnail ?? null,
    quantity: row.quantity,
    variantId: row.variantId ?? null,
    productId: row.productId ?? null,
    productTitle: row.productTitle ?? null,
    productDescription: row.productDescription ?? null,
    productSubtitle: row.productSubtitle ?? null,
    productType: row.productType ?? null,
    productTypeId: row.productTypeId ?? null,
    productCollection: row.productCollection ?? null,
    productHandle: row.productHandle ?? null,
    variantSku: row.variantSku ?? null,
    variantBarcode: row.variantBarcode ?? null,
    variantTitle: row.variantTitle ?? null,
    variantOptionValues: row.variantOptionValues ?? [],
    requiresShipping: row.requiresShipping,
    isDiscountable: row.isDiscountable,
    isGiftcard: row.isGiftcard,
    isTaxInclusive: row.isTaxInclusive,
    isCustomPrice: row.isCustomPrice,
    compareAtUnitPrice: row.compareAtUnitPrice ?? null,
    unitPrice: row.unitPrice,
    fulfilledQuantity: quantities.fulfilledQuantity ?? 0,
    shippedQuantity: quantities.shippedQuantity ?? 0,
    deliveredQuantity: quantities.deliveredQuantity ?? 0,
    returnRequestedQuantity: quantities.returnRequestedQuantity ?? 0,
    returnReceivedQuantity: quantities.returnReceivedQuantity ?? 0,
    returnDismissedQuantity: quantities.returnDismissedQuantity ?? 0,
    writtenOffQuantity: quantities.writtenOffQuantity ?? 0,
    ...totals,
    adjustments: adjustments.map(toOrderAdjustmentDTO),
    taxLines: taxLines.map(toOrderTaxLineDTO),
    metadata: row.metadata ?? {},
  };
}

export function toOrderShippingMethodDTO(
  row: OrderShippingMethodRow,
  totals: LineTotals,
  adjustments: OrderShippingMethodAdjustmentRow[] = [],
  taxLines: OrderShippingMethodTaxLineRow[] = []
): OrderShippingMethodDTO {
  return {
    id: row.id,
    orderId: row.orderId,
    name: row.name,
    description: row.description ?? null,
    amount: row.amount,
    isTaxInclusive: row.isTaxInclusive,
    isCustomAmount: row.isCustomAmount,
    shippingOptionId: row.shippingOptionId ?? null,
    data: row.data ?? {},
    ...totals,
    adjustments: adjustments.map(toOrderAdjustmentDTO),
    taxLines: taxLines.map(toOrderTaxLineDTO),
    metadata: row.metadata ?? {},
  };
}

export function toOrderSummaryDTO(
  row: OrderSummaryRow,
  totals: OrderTotalsDTO
): OrderSummaryDTO {
  return {
    id: row.id,
    orderId: row.orderId,
    version: row.version,
    totals,
  };
}

export function toOrderDTO(
  row: OrderRow,
  items: OrderLineItemDTO[],
  shippingMethods: OrderShippingMethodDTO[],
  summary: OrderSummaryDTO | null,
  totals: OrderTotalsDTO,
  shippingAddress: OrderAddressRow | null,
  billingAddress: OrderAddressRow | null
): OrderDTO {
  return {
    id: row.id,
    cartId: row.cartId,
    displayId: row.displayId,
    customDisplayId: row.customDisplayId ?? null,
    status: row.status,
    paymentStatus: row.paymentStatus,
    fulfillmentStatus: row.fulfillmentStatus,
    version: row.version,
    isDraftOrder: row.isDraftOrder,
    regionId: row.regionId ?? null,
    customerId: row.customerId ?? null,
    salesChannelId: row.salesChannelId ?? null,
    email: row.email ?? null,
    currencyCode: row.currencyCode,
    locale: row.locale ?? null,
    noNotification: row.noNotification ?? null,
    canceledAt: row.canceledAt ? row.canceledAt.toISOString() : null,
    shippingAddressId: row.shippingAddressId ?? null,
    billingAddressId: row.billingAddressId ?? null,
    shippingAddress: shippingAddress
      ? toOrderAddressDTO(shippingAddress)
      : null,
    billingAddress: billingAddress ? toOrderAddressDTO(billingAddress) : null,
    items,
    shippingMethods: shippingMethods,
    summary,
    ...totals,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}
