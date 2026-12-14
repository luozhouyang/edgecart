import type { VariantOptionValue } from "../common/data";
import type { Metadata } from "../common/metadata";
import type { TotalsSnapshot } from "../common/totals";

export interface CartAdjustmentDTO {
  id: string;
  code: string | null;
  promotionId: string | null;
  amount: number;
  isTaxInclusive: boolean;
  description: string | null;
  providerId: string | null;
}

export interface CartTaxLineDTO {
  id: string;
  description: string | null;
  code: string | null;
  rate: number;
  providerId: string | null;
  taxRateId: string | null;
}

export type CartTotalsDTO = TotalsSnapshot;

export interface CartLineItemTotals {
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  originalSubtotal: number;
  originalTotal: number;
  originalTaxTotal: number;
}

export interface CartShippingMethodTotals {
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  originalSubtotal: number;
  originalTotal: number;
  originalTaxTotal: number;
}

export interface CartLineItemDTO extends CartLineItemTotals {
  id: string;
  cartId: string;
  title: string;
  subtitle: string | null;
  thumbnail: string | null;
  quantity: number;
  variantId: string | null;
  productId: string | null;
  productTitle: string | null;
  productDescription: string | null;
  productSubtitle: string | null;
  productType: string | null;
  productTypeId: string | null;
  productCollection: string | null;
  productHandle: string | null;
  variantSku: string | null;
  variantBarcode: string | null;
  variantTitle: string | null;
  variantOptionValues: VariantOptionValue[];
  requiresShipping: boolean;
  isDiscountable: boolean;
  isGiftcard: boolean;
  isTaxInclusive: boolean;
  isCustomPrice: boolean;
  compareAtUnitPrice: number | null;
  unitPrice: number;
  adjustments: CartAdjustmentDTO[];
  taxLines: CartTaxLineDTO[];
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface CartShippingMethodDTO extends CartShippingMethodTotals {
  id: string;
  cartId: string;
  name: string;
  description: string | null;
  amount: number;
  isTaxInclusive: boolean;
  shippingOptionId: string | null;
  data: Metadata;
  adjustments: CartAdjustmentDTO[];
  taxLines: CartTaxLineDTO[];
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}

export interface CartAddressDTO {
  id: string;
  customerId: string | null;
  company: string | null;
  firstName: string | null;
  lastName: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  countryCode: string | null;
  province: string | null;
  postalCode: string | null;
  phone: string | null;
  metadata: Metadata;
}

export interface CartPromotionDTO {
  id: string;
  code: string | null;
  amount: number;
}

export interface CartGiftCardDTO {
  /** Gift card row id, used to remove the tender from the cart. */
  giftCardId: string;
  /** Payment row recording this gift-card tender. */
  paymentId: string;
  /** Last four characters of the card code, for display only. */
  last4: string;
  /** Amount of this tender in minor units. */
  amount: number;
}

export interface CartDTO extends CartTotalsDTO {
  id: string;
  regionId: string | null;
  customerId: string | null;
  salesChannelId: string | null;
  email: string | null;
  currencyCode: string;
  locale: string | null;
  completedAt: string | null;
  shippingAddressId: string | null;
  billingAddressId: string | null;
  shippingAddress: CartAddressDTO | null;
  billingAddress: CartAddressDTO | null;
  items: CartLineItemDTO[];
  shippingMethods: CartShippingMethodDTO[];
  promotions: CartPromotionDTO[];
  /**
   * Sum of the gift-card tenders applied to the cart's payment collection.
   * `total` remains the merchandise and shipping total (it is not reduced by
   * gift cards); callers compute the amount still due as
   * `total - giftCardTotal`.
   */
  giftCardTotal: number;
  /** Applied gift cards; canceled tenders are excluded. */
  giftCards: CartGiftCardDTO[];
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}
