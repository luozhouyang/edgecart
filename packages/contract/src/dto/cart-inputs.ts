import type { Metadata } from "../common/metadata";

export interface CreateCartRequest {
  regionId?: string;
  customerId?: string;
  email?: string;
  currencyCode?: string;
  locale?: string;
  salesChannelId?: string;
  metadata?: Metadata;
}

/** API body of `POST /carts/:id`. All fields are untrusted and optional. */
export interface UpdateCartRequest {
  email?: string | null;
  locale?: string | null;
  customerId?: string | null;
  regionId?: string | null;
  metadata?: Metadata;
  shippingAddress?: CartAddressRequest | null;
  billingAddress?: CartAddressRequest | null;
}

/** Nested shipping/billing address on cart update. */
export interface CartAddressRequest {
  company?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  countryCode?: string | null;
  province?: string | null;
  postalCode?: string | null;
  phone?: string | null;
  metadata?: Metadata;
}

/** API body of `POST /carts/:id/line-items`. */
export interface AddLineItemRequest {
  variantId?: string;
  quantity?: number;
  metadata?: Metadata;
}

/** API body of `POST /carts/:id/line-items/:lineId`. */
export interface UpdateLineItemRequest {
  quantity?: number;
}

/** API body of `POST /carts/:id/shipping-methods`. */
export interface ShippingMethodRequest {
  name?: string;
  description?: string;
  amount?: number;
  isTaxInclusive?: boolean;
  shippingOptionId?: string;
  metadata?: Metadata;
}

/** API body of `POST /carts/:id/customer`. */
export interface CartCustomerRequest {
  customerId?: string | null;
  email?: string | null;
}

/** API body of `POST /carts/:id/promotions`. */
export interface ApplyPromotionRequest {
  code?: string;
}

/** API body of `POST /store/gift-cards/redeem`. */
export interface RedeemGiftCardRequest {
  code: string;
  /**
   * Amount to draw from the card in minor units. Omitted applies as much as
   * the card and the cart's remaining amount allow.
   */
  amount?: number;
  idempotencyKey?: string;
}
