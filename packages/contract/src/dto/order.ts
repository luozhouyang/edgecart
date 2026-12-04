import type { Metadata } from "../common/metadata";
import type { LineTotals, TotalsSnapshot } from "../common/totals";
import type { VariantOptionValue } from "../common/data";

export type OrderTotalsDTO = TotalsSnapshot;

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
