import type { GeoZone } from "../common/data";
import type { Metadata } from "../common/metadata";

export interface FulfillmentAddressDTO {
  id: string;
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

export interface FulfillmentItemDTO {
  id: string;
  fulfillment_id: string;
  item_id: string;
  quantity: number;
  metadata: Metadata;
}

export interface FulfillmentLabelDTO {
  id: string;
  fulfillment_id: string;
  tracking_number: string;
  tracking_url: string | null;
  label_url: string | null;
  metadata: Metadata;
}

export interface FulfillmentDTO {
  id: string;
  order_id: string;
  location_id: string | null;
  provider_id: string | null;
  shipping_option_id: string | null;
  requires_shipping: boolean;
  data: Metadata;
  delivery_address: FulfillmentAddressDTO | null;
  items: FulfillmentItemDTO[];
  labels: FulfillmentLabelDTO[];
  packed_at: string | null;
  shipped_at: string | null;
  delivered_at: string | null;
  canceled_at: string | null;
  marked_shipped_by: string | null;
  created_by: string | null;
  status: string;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}

export interface FulfillmentSetDTO {
  id: string;
  name: string;
  type: string;
  metadata: Metadata;
}

export interface ServiceZoneDTO {
  id: string;
  name: string;
  fulfillment_set_id: string;
  geo_zones: GeoZone[];
  metadata: Metadata;
}

export interface ShippingProfileDTO {
  id: string;
  name: string;
  type: string;
  metadata: Metadata;
}

export interface ShippingOptionTypeDTO {
  id: string;
  label: string;
  description: string | null;
  code: string;
  metadata: Metadata;
}

export interface ShippingOptionPriceDTO {
  id: string;
  currency_code: string;
  region_id: string | null;
  amount: number;
}

export interface CalculatedShippingPriceDTO {
  calculated_amount: number;
  original_amount: number;
  currency_code: string;
  region_id: string | null;
}

export interface ShippingOptionDTO {
  id: string;
  name: string;
  price_type: string;
  data: Metadata;
  service_zone_id: string | null;
  shipping_profile_id: string | null;
  provider_id: string | null;
  shipping_option_type_id: string | null;
  prices: ShippingOptionPriceDTO[];
  calculated_price: CalculatedShippingPriceDTO | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}
