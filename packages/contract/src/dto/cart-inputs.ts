import type { Metadata } from "../common/metadata";

export interface CreateCartRequest {
  region_id?: string;
  customer_id?: string;
  email?: string;
  currency_code?: string;
  locale?: string;
  sales_channel_id?: string;
  metadata?: Metadata;
}

/** API body of `POST /carts/:id`. All fields are untrusted and optional. */
export interface UpdateCartRequest {
  email?: string | null;
  locale?: string | null;
  customer_id?: string | null;
  region_id?: string | null;
  metadata?: Metadata;
  shipping_address?: CartAddressRequest | null;
  billing_address?: CartAddressRequest | null;
}

/** Nested shipping/billing address on cart update. */
export interface CartAddressRequest {
  company?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  address_1?: string | null;
  address_2?: string | null;
  city?: string | null;
  country_code?: string | null;
  province?: string | null;
  postal_code?: string | null;
  phone?: string | null;
  metadata?: Metadata;
}

/** API body of `POST /carts/:id/line-items`. */
export interface AddLineItemRequest {
  variant_id?: string;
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
  is_tax_inclusive?: boolean;
  shipping_option_id?: string;
  metadata?: Metadata;
}

/** API body of `POST /carts/:id/customer`. */
export interface CartCustomerRequest {
  customer_id?: string | null;
  email?: string | null;
}

/** API body of `POST /carts/:id/promotions`. */
export interface ApplyPromotionRequest {
  code?: string;
}
