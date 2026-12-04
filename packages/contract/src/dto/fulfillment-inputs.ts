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
  trackingNumber?: string;
  trackingUrl?: string;
  labelUrl?: string;
}

/** Raw `delivery_address` object as accepted by the create API. */
export interface FulfillmentAddressRequest {
  company?: string;
  firstName?: string;
  lastName?: string;
  address1?: string;
  address2?: string;
  city?: string;
  countryCode?: string;
  province?: string;
  postalCode?: string;
  phone?: string;
}

/** Raw body of `POST /orders/:id/fulfillments`. */
export interface CreateFulfillmentRequest {
  items?: FulfillmentItemRequest[];
  labels?: FulfillmentLabelRequest[];
  locationId?: string;
  shippingOptionId?: string;
  providerId?: string;
  requiresShipping?: boolean;
  data?: FulfillmentData;
  metadata?: Metadata;
  deliveryAddress?: FulfillmentAddressRequest;
}

/** Raw body of `POST /fulfillments/:id/ship`. */
export interface ShipFulfillmentRequest {
  labels?: FulfillmentLabelRequest[];
  trackingNumbers?: string[];
  markedShippedBy?: string;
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
  fulfillmentSetId?: string;
  geoZones?: GeoZone[];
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
  currencyCode?: string;
  regionId?: string;
  amount?: number;
}

/** Raw body read by the shipping option create/update endpoints. */
export interface ShippingOptionRequest {
  name?: string;
  priceType?: "flat" | "calculated";
  data?: ShippingOptionData;
  serviceZoneId?: string;
  shippingProfileId?: string;
  providerId?: string;
  shippingOptionTypeId?: string;
  metadata?: Metadata;
  prices?: ShippingOptionPriceRequest[];
}
