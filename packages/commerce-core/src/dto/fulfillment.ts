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
    firstName: row.firstName ?? null,
    lastName: row.lastName ?? null,
    address1: row.address1 ?? null,
    address2: row.address2 ?? null,
    city: row.city ?? null,
    countryCode: row.countryCode ?? null,
    province: row.province ?? null,
    postalCode: row.postalCode ?? null,
    phone: row.phone ?? null,
    metadata: row.metadata ?? {},
  };
}

export function toFulfillmentItemDTO(
  row: FulfillmentItemRow
): FulfillmentItemDTO {
  return {
    id: row.id,
    fulfillmentId: row.fulfillmentId,
    itemId: row.itemId,
    quantity: row.quantity,
    metadata: row.metadata ?? {},
  };
}

export function toFulfillmentLabelDTO(
  row: FulfillmentLabelRow
): FulfillmentLabelDTO {
  return {
    id: row.id,
    fulfillmentId: row.fulfillmentId,
    trackingNumber: row.trackingNumber,
    trackingUrl: row.trackingUrl ?? null,
    labelUrl: row.labelUrl ?? null,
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
    orderId: row.orderId,
    locationId: row.locationId ?? null,
    providerId: row.providerId ?? null,
    shippingOptionId: row.shippingOptionId ?? null,
    requiresShipping: row.requiresShipping,
    data: row.data ?? {},
    deliveryAddress: deliveryAddress
      ? toFulfillmentAddressDTO(deliveryAddress)
      : null,
    items: items.map(toFulfillmentItemDTO),
    labels: labels.map(toFulfillmentLabelDTO),
    packedAt: toIso(row.packedAt),
    shippedAt: toIso(row.shippedAt),
    deliveredAt: toIso(row.deliveredAt),
    canceledAt: toIso(row.canceledAt),
    markedShippedBy: row.markedShippedBy ?? null,
    createdBy: row.createdBy ?? null,
    status: resolveFulfillmentStatus(row),
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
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
    fulfillmentSetId: row.fulfillmentSetId,
    geoZones: row.geoZones,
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
    currencyCode: row.currencyCode,
    regionId: row.regionId ?? null,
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
    priceType: row.priceType,
    data: row.data ?? {},
    serviceZoneId: row.serviceZoneId ?? null,
    shippingProfileId: row.shippingProfileId ?? null,
    providerId: row.providerId ?? null,
    shippingOptionTypeId: row.shippingOptionTypeId ?? null,
    prices: prices.map(toShippingOptionPriceDTO),
    calculatedPrice: calculatedPrice,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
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
