import type { InferSelectModel } from "drizzle-orm";
import type {
  cart,
  cartAddress,
  cartLineItem,
  cartLineItemAdjustment,
  cartLineItemTaxLine,
  cartShippingMethod,
  cartShippingMethodAdjustment,
  cartShippingMethodTaxLine,
} from "../schema/cart";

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

export interface CartAdjustmentDTO {
  id: string;
  code: string | null;
  promotion_id: string | null;
  amount: number;
  is_tax_inclusive: boolean;
  description: string | null;
  provider_id: string | null;
}

export interface CartTaxLineDTO {
  id: string;
  description: string | null;
  code: string | null;
  rate: number;
  provider_id: string | null;
  tax_rate_id: string | null;
}

export interface CartTotalsDTO {
  item_total: number;
  item_subtotal: number;
  item_tax_total: number;
  original_item_total: number;
  original_item_subtotal: number;
  original_item_tax_total: number;
  shipping_total: number;
  shipping_subtotal: number;
  shipping_tax_total: number;
  original_shipping_total: number;
  original_shipping_subtotal: number;
  original_shipping_tax_total: number;
  discount_total: number;
  discount_tax_total: number;
  gift_card_total: number;
  gift_card_tax_total: number;
  total: number;
  subtotal: number;
  tax_total: number;
}

export interface CartLineItemTotals {
  subtotal: number;
  discount_total: number;
  tax_total: number;
  total: number;
  original_subtotal: number;
  original_total: number;
  original_tax_total: number;
}

export interface CartShippingMethodTotals {
  subtotal: number;
  discount_total: number;
  tax_total: number;
  total: number;
  original_subtotal: number;
  original_total: number;
  original_tax_total: number;
}

export interface CartLineItemDTO extends CartLineItemTotals {
  id: string;
  cart_id: string;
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
  variant_option_values: unknown[];
  requires_shipping: boolean;
  is_discountable: boolean;
  is_giftcard: boolean;
  is_tax_inclusive: boolean;
  is_custom_price: boolean;
  compare_at_unit_price: number | null;
  unit_price: number;
  adjustments: CartAdjustmentDTO[];
  tax_lines: CartTaxLineDTO[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface CartShippingMethodDTO extends CartShippingMethodTotals {
  id: string;
  cart_id: string;
  name: string;
  description: string | null;
  amount: number;
  is_tax_inclusive: boolean;
  shipping_option_id: string | null;
  data: Record<string, unknown>;
  adjustments: CartAdjustmentDTO[];
  tax_lines: CartTaxLineDTO[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface CartAddressDTO {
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
  metadata: Record<string, unknown>;
}

export interface CartPromotionDTO {
  id: string;
  code: string | null;
  amount: number;
}

export interface CartDTO extends CartTotalsDTO {
  id: string;
  region_id: string | null;
  customer_id: string | null;
  sales_channel_id: string | null;
  email: string | null;
  currency_code: string;
  locale: string | null;
  completed_at: string | null;
  shipping_address_id: string | null;
  billing_address_id: string | null;
  shipping_address: CartAddressDTO | null;
  billing_address: CartAddressDTO | null;
  items: CartLineItemDTO[];
  shipping_methods: CartShippingMethodDTO[];
  promotions: CartPromotionDTO[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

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
