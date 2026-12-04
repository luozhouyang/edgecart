import type { GeoZone } from "../common/data";
import type { Metadata } from "../common/metadata";

export interface FulfillmentAddressDTO {
  id: string;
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

export interface FulfillmentItemDTO {
  id: string;
  fulfillmentId: string;
  itemId: string;
  quantity: number;
  metadata: Metadata;
}

export interface FulfillmentLabelDTO {
  id: string;
  fulfillmentId: string;
  trackingNumber: string;
  trackingUrl: string | null;
  labelUrl: string | null;
  metadata: Metadata;
}

export interface FulfillmentDTO {
  id: string;
  orderId: string;
  locationId: string | null;
  providerId: string | null;
  shippingOptionId: string | null;
  requiresShipping: boolean;
  data: Metadata;
  deliveryAddress: FulfillmentAddressDTO | null;
  items: FulfillmentItemDTO[];
  labels: FulfillmentLabelDTO[];
  packedAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  canceledAt: string | null;
  markedShippedBy: string | null;
  createdBy: string | null;
  status: string;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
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
  fulfillmentSetId: string;
  geoZones: GeoZone[];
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
  currencyCode: string;
  regionId: string | null;
  amount: number;
}

export interface CalculatedShippingPriceDTO {
  calculatedAmount: number;
  originalAmount: number;
  currencyCode: string;
  regionId: string | null;
}

export interface ShippingOptionDTO {
  id: string;
  name: string;
  priceType: string;
  data: Metadata;
  serviceZoneId: string | null;
  shippingProfileId: string | null;
  providerId: string | null;
  shippingOptionTypeId: string | null;
  prices: ShippingOptionPriceDTO[];
  calculatedPrice: CalculatedShippingPriceDTO | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}
