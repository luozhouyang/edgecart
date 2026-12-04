import type { InferSelectModel } from "drizzle-orm";
import type {
  CalculatedShippingPriceDTO,
  FulfillmentAddressDTO,
  FulfillmentDTO,
  FulfillmentItemDTO,
  FulfillmentLabelDTO,
  FulfillmentSetDTO,
  ServiceZoneDTO,
  ShippingOptionDTO,
  ShippingOptionPriceDTO,
  ShippingOptionTypeDTO,
  ShippingProfileDTO,
} from "@edgecart/contract";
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
} from "../schemas/fulfillment";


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
