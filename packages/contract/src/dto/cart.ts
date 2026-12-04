import type { VariantOptionValue } from "../common/data";
import type { Metadata } from "../common/metadata";
import type { TotalsSnapshot } from "../common/totals";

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

export type CartTotalsDTO = TotalsSnapshot;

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
  variant_option_values: VariantOptionValue[];
  requires_shipping: boolean;
  is_discountable: boolean;
  is_giftcard: boolean;
  is_tax_inclusive: boolean;
  is_custom_price: boolean;
  compare_at_unit_price: number | null;
  unit_price: number;
  adjustments: CartAdjustmentDTO[];
  tax_lines: CartTaxLineDTO[];
  metadata: Metadata;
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
  data: Metadata;
  adjustments: CartAdjustmentDTO[];
  tax_lines: CartTaxLineDTO[];
  metadata: Metadata;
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
  metadata: Metadata;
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
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}
