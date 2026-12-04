import type { InferSelectModel } from "drizzle-orm";
import type {
  CartAdjustmentDTO,
  CartAddressDTO,
  CartDTO,
  CartLineItemDTO,
  CartLineItemTotals,
  CartPromotionDTO,
  CartShippingMethodDTO,
  CartShippingMethodTotals,
  CartTaxLineDTO,
  CartTotalsDTO,
} from "@edgecart/contract";
import type {
  cart,
  cartAddress,
  cartLineItem,
  cartLineItemAdjustment,
  cartLineItemTaxLine,
  cartShippingMethod,
  cartShippingMethodAdjustment,
  cartShippingMethodTaxLine,
} from "../schemas/cart";

export type CartRow = InferSelectModel<typeof cart>;
export type CartLineItemRow = InferSelectModel<typeof cartLineItem>;
export type CartAddressRow = InferSelectModel<typeof cartAddress>;
export type CartShippingMethodRow = InferSelectModel<typeof cartShippingMethod>;
export type CartLineItemAdjustmentRow = InferSelectModel<
  typeof cartLineItemAdjustment
>;
export type CartLineItemTaxLineRow = InferSelectModel<
  typeof cartLineItemTaxLine
>;
export type CartShippingMethodAdjustmentRow = InferSelectModel<
  typeof cartShippingMethodAdjustment
>;
export type CartShippingMethodTaxLineRow = InferSelectModel<
  typeof cartShippingMethodTaxLine
>;

export function toCartAdjustmentDTO(
  row: CartLineItemAdjustmentRow | CartShippingMethodAdjustmentRow
): CartAdjustmentDTO {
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

export function toCartTaxLineDTO(
  row: CartLineItemTaxLineRow | CartShippingMethodTaxLineRow
): CartTaxLineDTO {
  return {
    id: row.id,
    description: row.description ?? null,
    code: row.code ?? null,
    rate: row.rate,
    provider_id: row.providerId ?? null,
    tax_rate_id: row.taxRateId ?? null,
  };
}

export function toCartAddressDTO(row: CartAddressRow): CartAddressDTO {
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

export function toCartLineItemDTO(
  row: CartLineItemRow,
  totals: CartLineItemTotals,
  adjustments: CartLineItemAdjustmentRow[] = [],
  taxLines: CartLineItemTaxLineRow[] = [],
  computedTaxLines: CartTaxLineDTO[] = [],
  computedAdjustments: CartAdjustmentDTO[] = []
): CartLineItemDTO {
  return {
    id: row.id,
    cart_id: row.cartId,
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
    ...totals,
    adjustments: [
      ...adjustments.map(toCartAdjustmentDTO),
      ...computedAdjustments,
    ],
    tax_lines: [...taxLines.map(toCartTaxLineDTO), ...computedTaxLines],
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toCartShippingMethodDTO(
  row: CartShippingMethodRow,
  totals: CartShippingMethodTotals,
  adjustments: CartShippingMethodAdjustmentRow[] = [],
  taxLines: CartShippingMethodTaxLineRow[] = [],
  computedTaxLines: CartTaxLineDTO[] = [],
  computedAdjustments: CartAdjustmentDTO[] = []
): CartShippingMethodDTO {
  return {
    id: row.id,
    cart_id: row.cartId,
    name: row.name,
    description: row.description ?? null,
    amount: row.amount,
    is_tax_inclusive: row.isTaxInclusive,
    shipping_option_id: row.shippingOptionId ?? null,
    data: row.data ?? {},
    ...totals,
    adjustments: [
      ...adjustments.map(toCartAdjustmentDTO),
      ...computedAdjustments,
    ],
    tax_lines: [...taxLines.map(toCartTaxLineDTO), ...computedTaxLines],
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toCartDTO(
  row: CartRow,
  items: CartLineItemDTO[],
  shippingMethods: CartShippingMethodDTO[],
  totals: CartTotalsDTO,
  shippingAddress: CartAddressRow | null,
  billingAddress: CartAddressRow | null,
  promotions: CartPromotionDTO[] = []
): CartDTO {
  return {
    id: row.id,
    region_id: row.regionId ?? null,
    customer_id: row.customerId ?? null,
    sales_channel_id: row.salesChannelId ?? null,
    email: row.email ?? null,
    currency_code: row.currencyCode,
    locale: row.locale ?? null,
    completed_at: row.completedAt ? row.completedAt.toISOString() : null,
    shipping_address_id: row.shippingAddressId ?? null,
    billing_address_id: row.billingAddressId ?? null,
    shipping_address: shippingAddress
      ? toCartAddressDTO(shippingAddress)
      : null,
    billing_address: billingAddress ? toCartAddressDTO(billingAddress) : null,
    items,
    shipping_methods: shippingMethods,
    promotions,
    ...totals,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
