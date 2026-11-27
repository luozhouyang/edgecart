import type { InferSelectModel } from "drizzle-orm";
import type {
  fulfillment,
  fulfillmentAddress,
  fulfillmentItem,
  fulfillmentLabel,
  fulfillmentSet,
  serviceZone,
  shippingOption,
  shippingOptionPrice,
  shippingOptionType,
  shippingProfile,
} from "../schema/fulfillment";

export type FulfillmentRow = InferSelectModel<typeof fulfillment>;
export type FulfillmentAddressRow = InferSelectModel<typeof fulfillmentAddress>;
export type FulfillmentItemRow = InferSelectModel<typeof fulfillmentItem>;
export type FulfillmentLabelRow = InferSelectModel<typeof fulfillmentLabel>;
export type FulfillmentSetRow = InferSelectModel<typeof fulfillmentSet>;
export type ServiceZoneRow = InferSelectModel<typeof serviceZone>;
export type ShippingProfileRow = InferSelectModel<typeof shippingProfile>;
export type ShippingOptionTypeRow = InferSelectModel<
  typeof shippingOptionType
>;
export type ShippingOptionRow = InferSelectModel<typeof shippingOption>;
export type ShippingOptionPriceRow = InferSelectModel<
  typeof shippingOptionPrice
>;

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
  metadata: Record<string, unknown>;
}

export interface FulfillmentItemDTO {
  id: string;
  fulfillment_id: string;
  item_id: string;
  quantity: number;
  metadata: Record<string, unknown>;
}

export interface FulfillmentLabelDTO {
  id: string;
  fulfillment_id: string;
  tracking_number: string;
  tracking_url: string | null;
  label_url: string | null;
  metadata: Record<string, unknown>;
}

export interface FulfillmentDTO {
  id: string;
  order_id: string;
  location_id: string | null;
  provider_id: string | null;
  shipping_option_id: string | null;
  requires_shipping: boolean;
  data: Record<string, unknown>;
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
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface FulfillmentSetDTO {
  id: string;
  name: string;
  type: string;
  metadata: Record<string, unknown>;
}

export interface ServiceZoneDTO {
  id: string;
  name: string;
  fulfillment_set_id: string;
  geo_zones: Record<string, unknown>[];
  metadata: Record<string, unknown>;
}

export interface ShippingProfileDTO {
  id: string;
  name: string;
  type: string;
  metadata: Record<string, unknown>;
}

export interface ShippingOptionTypeDTO {
  id: string;
  label: string;
  description: string | null;
  code: string;
  metadata: Record<string, unknown>;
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
  data: Record<string, unknown>;
  service_zone_id: string | null;
  shipping_profile_id: string | null;
  provider_id: string | null;
  shipping_option_type_id: string | null;
  prices: ShippingOptionPriceDTO[];
  calculated_price: CalculatedShippingPriceDTO | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export function toFulfillmentAddressDTO(
  row: FulfillmentAddressRow
): FulfillmentAddressDTO {
  return {
    id: row.id,
    company: row.company ?? null,
    first_name: row.firstName ?? null,
    last_name: row.lastName ?? null,
    address_1: row.address1 ?? null,
    address_2: row.address2 ?? null,
    city: row.city ?? null,
    country_code: row.countryCode ?? null,
    province: row.province ?? null,
    postal_code: row.postalCode ?? null,
    phone: row.phone ?? null,
    metadata: row.metadata ?? {},
  };
}

export function toFulfillmentItemDTO(
  row: FulfillmentItemRow
): FulfillmentItemDTO {
  return {
    id: row.id,
    fulfillment_id: row.fulfillmentId,
    item_id: row.itemId,
    quantity: row.quantity,
    metadata: row.metadata ?? {},
  };
}

export function toFulfillmentLabelDTO(
  row: FulfillmentLabelRow
): FulfillmentLabelDTO {
  return {
    id: row.id,
    fulfillment_id: row.fulfillmentId,
    tracking_number: row.trackingNumber,
    tracking_url: row.trackingUrl ?? null,
    label_url: row.labelUrl ?? null,
    metadata: row.metadata ?? {},
  };
}

export function toFulfillmentDTO(
  row: FulfillmentRow,
  items: FulfillmentItemRow[],
  labels: FulfillmentLabelRow[],
  deliveryAddress: FulfillmentAddressRow | null
): FulfillmentDTO {
  return {
    id: row.id,
    order_id: row.orderId,
    location_id: row.locationId ?? null,
    provider_id: row.providerId ?? null,
    shipping_option_id: row.shippingOptionId ?? null,
    requires_shipping: row.requiresShipping,
    data: row.data ?? {},
    delivery_address: deliveryAddress
      ? toFulfillmentAddressDTO(deliveryAddress)
      : null,
    items: items.map(toFulfillmentItemDTO),
    labels: labels.map(toFulfillmentLabelDTO),
    packed_at: toIso(row.packedAt),
    shipped_at: toIso(row.shippedAt),
    delivered_at: toIso(row.deliveredAt),
    canceled_at: toIso(row.canceledAt),
    marked_shipped_by: row.markedShippedBy ?? null,
    created_by: row.createdBy ?? null,
    status: resolveFulfillmentStatus(row),
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toFulfillmentSetDTO(row: FulfillmentSetRow): FulfillmentSetDTO {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    metadata: row.metadata ?? {},
  };
}

export function toServiceZoneDTO(row: ServiceZoneRow): ServiceZoneDTO {
  return {
    id: row.id,
    name: row.name,
    fulfillment_set_id: row.fulfillmentSetId,
    geo_zones: row.geoZones,
    metadata: row.metadata ?? {},
  };
}

export function toShippingProfileDTO(
  row: ShippingProfileRow
): ShippingProfileDTO {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    metadata: row.metadata ?? {},
  };
}

export function toShippingOptionTypeDTO(
  row: ShippingOptionTypeRow
): ShippingOptionTypeDTO {
  return {
    id: row.id,
    label: row.label,
    description: row.description ?? null,
    code: row.code,
    metadata: row.metadata ?? {},
  };
}

export function toShippingOptionPriceDTO(
  row: ShippingOptionPriceRow
): ShippingOptionPriceDTO {
  return {
    id: row.id,
    currency_code: row.currencyCode,
    region_id: row.regionId ?? null,
    amount: row.amount,
  };
}

export function toShippingOptionDTO(
  row: ShippingOptionRow,
  prices: ShippingOptionPriceRow[],
  calculatedPrice: CalculatedShippingPriceDTO | null
): ShippingOptionDTO {
  return {
    id: row.id,
    name: row.name,
    price_type: row.priceType,
    data: row.data ?? {},
    service_zone_id: row.serviceZoneId ?? null,
    shipping_profile_id: row.shippingProfileId ?? null,
    provider_id: row.providerId ?? null,
    shipping_option_type_id: row.shippingOptionTypeId ?? null,
    prices: prices.map(toShippingOptionPriceDTO),
    calculated_price: calculatedPrice,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    deleted_at: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

function resolveFulfillmentStatus(row: FulfillmentRow): string {
  if (row.canceledAt) {
    return "canceled";
  }
  if (row.deliveredAt) {
    return "delivered";
  }
  if (row.shippedAt) {
    return "shipped";
  }
  return "packed";
}

function toIso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}
