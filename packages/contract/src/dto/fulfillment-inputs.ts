import type {
  FulfillmentData,
  GeoZone,
  ShippingOptionData,
} from "../common/data";
import type { Metadata } from "../common/metadata";

/** One `items[]` entry as accepted by the create-fulfillment API. */
export interface FulfillmentItemRequest {
  id?: string;
  quantity?: number;
}

/** One `labels[]` entry as accepted by the fulfillment APIs. */
export interface FulfillmentLabelRequest {
  tracking_number?: string;
  tracking_url?: string;
  label_url?: string;
}

/** Raw `delivery_address` object as accepted by the create API. */
export interface FulfillmentAddressRequest {
  company?: string;
  first_name?: string;
  last_name?: string;
  address_1?: string;
  address_2?: string;
  city?: string;
  country_code?: string;
  province?: string;
  postal_code?: string;
  phone?: string;
}

/** Raw body of `POST /orders/:id/fulfillments`. */
export interface CreateFulfillmentRequest {
  items?: FulfillmentItemRequest[];
  labels?: FulfillmentLabelRequest[];
  location_id?: string;
  shipping_option_id?: string;
  provider_id?: string;
  requires_shipping?: boolean;
  data?: FulfillmentData;
  metadata?: Metadata;
  delivery_address?: FulfillmentAddressRequest;
}

/** Raw body of `POST /fulfillments/:id/ship`. */
export interface ShipFulfillmentRequest {
  labels?: FulfillmentLabelRequest[];
  tracking_numbers?: string[];
  marked_shipped_by?: string;
}

/** Raw body of `POST /fulfillment-sets`. */
export interface CreateFulfillmentSetRequest {
  name?: string;
  type?: string;
  metadata?: Metadata;
}

/** Raw body of `POST /service-zones`. */
export interface CreateServiceZoneRequest {
  name?: string;
  fulfillment_set_id?: string;
  geo_zones?: GeoZone[];
  metadata?: Metadata;
}

/** Raw body of `POST /shipping-profiles`. */
export interface CreateShippingProfileRequest {
  name?: string;
  type?: string;
  metadata?: Metadata;
}

/** Raw body of `POST /shipping-option-types`. */
export interface CreateShippingOptionTypeRequest {
  label?: string;
  code?: string;
  description?: string;
  metadata?: Metadata;
}

/** One `prices[]` entry as accepted by the shipping option API. */
export interface ShippingOptionPriceRequest {
  currency_code?: string;
  region_id?: string;
  amount?: number;
}

/** Raw body read by the shipping option create/update endpoints. */
export interface ShippingOptionRequest {
  name?: string;
  price_type?: "flat" | "calculated";
  data?: ShippingOptionData;
  service_zone_id?: string;
  shipping_profile_id?: string;
  provider_id?: string;
  shipping_option_type_id?: string;
  metadata?: Metadata;
  prices?: ShippingOptionPriceRequest[];
}
