import type { InferSelectModel } from "drizzle-orm";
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
import type { CartTotalsDTO } from "./cart";
import type { LineTotals } from "../common/totals";
import type { VariantOptionValue } from "../common/data";
import type { Metadata } from "../common/metadata";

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

export type OrderTotalsDTO = CartTotalsDTO;

export interface OrderAddressDTO {
  id: string;
  customer_id: string | null;
  company: string | null;
  first_name: string | null;
  last_name: string | null;
  address_1: string | null;
  address_2: string | null;
  city: string | null;
  country_code: string | null;
  province: string | null;
  postal_code: string | null;
  phone: string | null;
  metadata: Metadata;
}

export interface OrderAdjustmentDTO {
  id: string;
  code: string | null;
  promotion_id: string | null;
  amount: number;
  is_tax_inclusive: boolean;
  description: string | null;
  provider_id: string | null;
}

export interface OrderTaxLineDTO {
  id: string;
  description: string | null;
  code: string | null;
  rate: number;
  provider_id: string | null;
  tax_rate_id: string | null;
}

export interface OrderLineItemDTO extends LineTotals {
  id: string;
  order_id: string;
  version: number;
  title: string;
  subtitle: string | null;
  thumbnail: string | null;
  quantity: number;
  variant_id: string | null;
  product_id: string | null;
  product_title: string | null;
  product_description: string | null;
  product_subtitle: string | null;
  product_type: string | null;
  product_type_id: string | null;
  product_collection: string | null;
  product_handle: string | null;
  variant_sku: string | null;
  variant_barcode: string | null;
  variant_title: string | null;
  variant_option_values: VariantOptionValue[];
  requires_shipping: boolean;
  is_discountable: boolean;
  is_giftcard: boolean;
  is_tax_inclusive: boolean;
  is_custom_price: boolean;
  compare_at_unit_price: number | null;
  unit_price: number;
  fulfilled_quantity: number;
  shipped_quantity: number;
  delivered_quantity: number;
  return_requested_quantity: number;
  return_received_quantity: number;
  return_dismissed_quantity: number;
  written_off_quantity: number;
  adjustments: OrderAdjustmentDTO[];
  tax_lines: OrderTaxLineDTO[];
  metadata: Metadata;
}

export interface OrderShippingMethodDTO extends LineTotals {
  id: string;
  order_id: string;
  name: string;
  description: string | null;
  amount: number;
  is_tax_inclusive: boolean;
  is_custom_amount: boolean;
  shipping_option_id: string | null;
  data: Metadata;
  adjustments: OrderAdjustmentDTO[];
  tax_lines: OrderTaxLineDTO[];
  metadata: Metadata;
}

export interface OrderSummaryDTO {
  id: string;
  order_id: string;
  version: number;
  totals: OrderTotalsDTO;
}

export interface OrderDTO extends OrderTotalsDTO {
  id: string;
  cart_id: string;
  display_id: number;
  custom_display_id: string | null;
  status: string;
  payment_status: string;
  fulfillment_status: string;
  version: number;
  is_draft_order: boolean;
  region_id: string | null;
  customer_id: string | null;
  sales_channel_id: string | null;
  email: string | null;
  currency_code: string;
  locale: string | null;
  no_notification: boolean | null;
  canceled_at: string | null;
  shipping_address_id: string | null;
  billing_address_id: string | null;
  shipping_address: OrderAddressDTO | null;
  billing_address: OrderAddressDTO | null;
  items: OrderLineItemDTO[];
  shipping_methods: OrderShippingMethodDTO[];
  summary: OrderSummaryDTO | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  /**
   * Bearer token for guest order reads. Only present in the cart completion
   * response; admin and list responses never expose it.
   */
  guest_token?: string;
}

export function toOrderAddressDTO(row: OrderAddressRow): OrderAddressDTO {
  return {
    id: row.id,
    customer_id: row.customerId ?? null,
    company: row.company ?? null,
    first_name: row.firstName ?? null,
    last_name: row.lastName ?? null,
    address_1: row.address1 ?? null,
    address_2: row.address2 ?? null,
    city: row.city ?? null,
    country_code: row.countryCode ?? null,
    province: row.province ?? null,
    postal_code: row.postalCode ?? null,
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
    promotion_id: row.promotionId ?? null,
    amount: row.amount,
    is_tax_inclusive: row.isTaxInclusive,
    description: row.description ?? null,
    provider_id: row.providerId ?? null,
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
    provider_id: row.providerId ?? null,
    tax_rate_id: row.taxRateId ?? null,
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
    order_id: row.orderId,
    version,
    title: row.title,
    subtitle: row.subtitle ?? null,
    thumbnail: row.thumbnail ?? null,
    quantity: row.quantity,
    variant_id: row.variantId ?? null,
    product_id: row.productId ?? null,
    product_title: row.productTitle ?? null,
    product_description: row.productDescription ?? null,
    product_subtitle: row.productSubtitle ?? null,
    product_type: row.productType ?? null,
    product_type_id: row.productTypeId ?? null,
    product_collection: row.productCollection ?? null,
    product_handle: row.productHandle ?? null,
    variant_sku: row.variantSku ?? null,
    variant_barcode: row.variantBarcode ?? null,
    variant_title: row.variantTitle ?? null,
    variant_option_values: row.variantOptionValues ?? [],
    requires_shipping: row.requiresShipping,
    is_discountable: row.isDiscountable,
    is_giftcard: row.isGiftcard,
    is_tax_inclusive: row.isTaxInclusive,
    is_custom_price: row.isCustomPrice,
    compare_at_unit_price: row.compareAtUnitPrice ?? null,
    unit_price: row.unitPrice,
    fulfilled_quantity: quantities.fulfilledQuantity ?? 0,
    shipped_quantity: quantities.shippedQuantity ?? 0,
    delivered_quantity: quantities.deliveredQuantity ?? 0,
    return_requested_quantity: quantities.returnRequestedQuantity ?? 0,
    return_received_quantity: quantities.returnReceivedQuantity ?? 0,
    return_dismissed_quantity: quantities.returnDismissedQuantity ?? 0,
    written_off_quantity: quantities.writtenOffQuantity ?? 0,
    ...totals,
    adjustments: adjustments.map(toOrderAdjustmentDTO),
    tax_lines: taxLines.map(toOrderTaxLineDTO),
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
    order_id: row.orderId,
    name: row.name,
    description: row.description ?? null,
    amount: row.amount,
    is_tax_inclusive: row.isTaxInclusive,
    is_custom_amount: row.isCustomAmount,
    shipping_option_id: row.shippingOptionId ?? null,
    data: row.data ?? {},
    ...totals,
    adjustments: adjustments.map(toOrderAdjustmentDTO),
    tax_lines: taxLines.map(toOrderTaxLineDTO),
    metadata: row.metadata ?? {},
  };
}

export function toOrderSummaryDTO(
  row: OrderSummaryRow,
  totals: OrderTotalsDTO
): OrderSummaryDTO {
  return {
    id: row.id,
    order_id: row.orderId,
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
    cart_id: row.cartId,
    display_id: row.displayId,
    custom_display_id: row.customDisplayId ?? null,
    status: row.status,
    payment_status: row.paymentStatus,
    fulfillment_status: row.fulfillmentStatus,
    version: row.version,
    is_draft_order: row.isDraftOrder,
    region_id: row.regionId ?? null,
    customer_id: row.customerId ?? null,
    sales_channel_id: row.salesChannelId ?? null,
    email: row.email ?? null,
    currency_code: row.currencyCode,
    locale: row.locale ?? null,
    no_notification: row.noNotification ?? null,
    canceled_at: row.canceledAt ? row.canceledAt.toISOString() : null,
    shipping_address_id: row.shippingAddressId ?? null,
    billing_address_id: row.billingAddressId ?? null,
    shipping_address: shippingAddress
      ? toOrderAddressDTO(shippingAddress)
      : null,
    billing_address: billingAddress ? toOrderAddressDTO(billingAddress) : null,
    items,
    shipping_methods: shippingMethods,
    summary,
    ...totals,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    deleted_at: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}
