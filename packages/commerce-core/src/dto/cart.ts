import type { InferSelectModel } from "drizzle-orm";
import type {
  CartAdjustmentDTO,
  CartAddressDTO,
  CartDTO,
  CartGiftCardDTO,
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
    promotionId: row.promotionId ?? null,
    amount: row.amount,
    isTaxInclusive: row.isTaxInclusive,
    description: row.description ?? null,
    providerId: row.providerId ?? null,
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
    providerId: row.providerId ?? null,
    taxRateId: row.taxRateId ?? null,
  };
}

export function toCartAddressDTO(row: CartAddressRow): CartAddressDTO {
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
    cartId: row.cartId,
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
    ...totals,
    adjustments: [
      ...adjustments.map(toCartAdjustmentDTO),
      ...computedAdjustments,
    ],
    taxLines: [...taxLines.map(toCartTaxLineDTO), ...computedTaxLines],
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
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
    cartId: row.cartId,
    name: row.name,
    description: row.description ?? null,
    amount: row.amount,
    isTaxInclusive: row.isTaxInclusive,
    shippingOptionId: row.shippingOptionId ?? null,
    data: row.data ?? {},
    ...totals,
    adjustments: [
      ...adjustments.map(toCartAdjustmentDTO),
      ...computedAdjustments,
    ],
    taxLines: [...taxLines.map(toCartTaxLineDTO), ...computedTaxLines],
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toCartDTO(
  row: CartRow,
  items: CartLineItemDTO[],
  shippingMethods: CartShippingMethodDTO[],
  totals: CartTotalsDTO,
  shippingAddress: CartAddressRow | null,
  billingAddress: CartAddressRow | null,
  promotions: CartPromotionDTO[] = [],
  giftCards: CartGiftCardDTO[] = []
): CartDTO {
  return {
    id: row.id,
    regionId: row.regionId ?? null,
    customerId: row.customerId ?? null,
    salesChannelId: row.salesChannelId ?? null,
    email: row.email ?? null,
    currencyCode: row.currencyCode,
    locale: row.locale ?? null,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    shippingAddressId: row.shippingAddressId ?? null,
    billingAddressId: row.billingAddressId ?? null,
    shippingAddress: shippingAddress
      ? toCartAddressDTO(shippingAddress)
      : null,
    billingAddress: billingAddress ? toCartAddressDTO(billingAddress) : null,
    items,
    shippingMethods: shippingMethods,
    promotions,
    ...totals,
    // The pricing engine always zeroes this field; the tenders applied to the
    // payment collection are the source of truth.
    giftCardTotal: giftCards.reduce((sum, card) => sum + card.amount, 0),
    giftCards,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
