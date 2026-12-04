import { z } from "zod";
import { CLAIM_TYPES, SHIPPING_OPTION_PRICE_TYPES } from "@edgecart/contract";
import {
  idSchema,
  metadataSchema,
  optionalBoolean,
  optionalIdSchema,
  optionalMetadataSchema,
  optionalString,
  requiredString,
} from "./common";

const fulfillmentItemSchema = z.object({
  id: idSchema,
  quantity: z.number().int().positive(),
});

const fulfillmentLabelSchema = z.object({
  tracking_number: requiredString(200),
  tracking_url: optionalString(500),
  label_url: optionalString(500),
});

const deliveryAddressSchema = z.object({
  company: optionalString(120),
  first_name: optionalString(120),
  last_name: optionalString(120),
  address_1: optionalString(200),
  address_2: optionalString(200),
  city: optionalString(120),
  country_code: optionalString(2),
  province: optionalString(120),
  postal_code: optionalString(40),
  phone: optionalString(40),
});

type FulfillmentLabelInput = {
  trackingNumber: string;
  trackingUrl?: string;
  labelUrl?: string;
};

type DeliveryAddressInput = {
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
};

function toFulfillmentLabel(
  label: z.output<typeof fulfillmentLabelSchema>
): FulfillmentLabelInput {
  return {
    trackingNumber: label.tracking_number,
    ...(label.tracking_url !== undefined
      ? { trackingUrl: label.tracking_url }
      : {}),
    ...(label.label_url !== undefined ? { labelUrl: label.label_url } : {}),
  };
}

function toDeliveryAddress(
  address: z.output<typeof deliveryAddressSchema>
): DeliveryAddressInput {
  return {
    ...(address.company !== undefined ? { company: address.company } : {}),
    ...(address.first_name !== undefined
      ? { firstName: address.first_name }
      : {}),
    ...(address.last_name !== undefined
      ? { lastName: address.last_name }
      : {}),
    ...(address.address_1 !== undefined
      ? { address1: address.address_1 }
      : {}),
    ...(address.address_2 !== undefined
      ? { address2: address.address_2 }
      : {}),
    ...(address.city !== undefined ? { city: address.city } : {}),
    ...(address.country_code !== undefined
      ? { countryCode: address.country_code }
      : {}),
    ...(address.province !== undefined ? { province: address.province } : {}),
    ...(address.postal_code !== undefined
      ? { postalCode: address.postal_code }
      : {}),
    ...(address.phone !== undefined ? { phone: address.phone } : {}),
  };
}

export const createFulfillmentSchema = z
  .object({
    items: z.array(fulfillmentItemSchema).min(1),
    labels: z.array(fulfillmentLabelSchema).optional(),
    location_id: optionalIdSchema,
    shipping_option_id: optionalIdSchema,
    provider_id: optionalIdSchema,
    requires_shipping: optionalBoolean(),
    data: metadataSchema.optional(),
    metadata: optionalMetadataSchema,
    delivery_address: deliveryAddressSchema.optional(),
  })
  .transform((body) => ({
    items: body.items,
    labels: (body.labels ?? []).map(toFulfillmentLabel),
    ...(body.location_id !== undefined
      ? { locationId: body.location_id }
      : {}),
    ...(body.shipping_option_id !== undefined
      ? { shippingOptionId: body.shipping_option_id }
      : {}),
    ...(body.provider_id !== undefined
      ? { providerId: body.provider_id }
      : {}),
    requiresShipping: body.requires_shipping ?? true,
    ...(body.data !== undefined ? { data: body.data } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    ...(body.delivery_address !== undefined
      ? { deliveryAddress: toDeliveryAddress(body.delivery_address) }
      : {}),
  }))
  .superRefine((input, ctx) => {
    const seen = new Set<string>();
    input.items.forEach((item, index) => {
      if (seen.has(item.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate item: ${item.id}`,
          path: ["items", index, "id"],
        });
      }
      seen.add(item.id);
    });
  });

export const shipFulfillmentSchema = z
  .object({
    labels: z.array(fulfillmentLabelSchema).optional(),
    tracking_numbers: z.array(z.string().trim().min(1)).optional(),
    marked_shipped_by: optionalString(120),
  })
  .transform((body) => ({
    labels:
      body.labels && body.labels.length > 0
        ? body.labels.map(toFulfillmentLabel)
        : (body.tracking_numbers ?? []).map(
            (trackingNumber): FulfillmentLabelInput => ({ trackingNumber })
          ),
    ...(body.marked_shipped_by !== undefined
      ? { markedShippedBy: body.marked_shipped_by }
      : {}),
  }))
  .superRefine((input, ctx) => {
    if (input.labels.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "labels or tracking_numbers are required",
        path: ["labels"],
      });
    }
  });

export const createFulfillmentSetSchema = z
  .object({
    name: requiredString(120),
    type: optionalString(60),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    name: body.name,
    type: body.type ?? "shipping",
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

const geoZoneSchema = z.object({
  type: optionalString(),
  country_code: optionalString(2),
  countryCode: optionalString(2),
});

export const createServiceZoneSchema = z
  .object({
    name: requiredString(120),
    fulfillment_set_id: idSchema,
    geo_zones: z.array(geoZoneSchema).optional(),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    name: body.name,
    fulfillmentSetId: body.fulfillment_set_id,
    ...(body.geo_zones !== undefined ? { geoZones: body.geo_zones } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const createShippingProfileSchema = z
  .object({
    name: requiredString(120),
    type: optionalString(60),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    name: body.name,
    type: body.type ?? "default",
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const createShippingOptionTypeSchema = z
  .object({
    label: requiredString(120),
    code: requiredString(60),
    description: optionalString(500),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    label: body.label,
    code: body.code,
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

const shippingOptionPriceSchema = z
  .object({
    currency_code: requiredString(3),
    region_id: optionalIdSchema,
    amount: z.number().int().min(0),
  })
  .transform((price) => ({
    currencyCode: price.currency_code,
    ...(price.region_id !== undefined ? { regionId: price.region_id } : {}),
    amount: price.amount,
  }));

const shippingOptionFields = {
  price_type: z
    .enum(SHIPPING_OPTION_PRICE_TYPES)
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
  data: metadataSchema.optional(),
  service_zone_id: optionalIdSchema,
  shipping_profile_id: optionalIdSchema,
  provider_id: optionalIdSchema,
  shipping_option_type_id: optionalIdSchema,
  metadata: optionalMetadataSchema,
  prices: z.array(shippingOptionPriceSchema).optional(),
};

const shippingOptionBodySchema = z.object({
  ...shippingOptionFields,
  name: optionalString(120),
});

function toShippingOptionFields(
  body: z.output<typeof shippingOptionBodySchema>
) {
  return {
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.price_type !== undefined ? { priceType: body.price_type } : {}),
    ...(body.data !== undefined ? { data: body.data } : {}),
    ...(body.service_zone_id !== undefined
      ? { serviceZoneId: body.service_zone_id }
      : {}),
    ...(body.shipping_profile_id !== undefined
      ? { shippingProfileId: body.shipping_profile_id }
      : {}),
    ...(body.provider_id !== undefined
      ? { providerId: body.provider_id }
      : {}),
    ...(body.shipping_option_type_id !== undefined
      ? { shippingOptionTypeId: body.shipping_option_type_id }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    ...(body.prices !== undefined ? { prices: body.prices } : {}),
  };
}

export const createShippingOptionSchema = z
  .object({
    ...shippingOptionFields,
    name: requiredString(120),
  })
  .transform((body) => ({
    ...toShippingOptionFields(body),
    name: body.name,
  }));

export const updateShippingOptionSchema =
  shippingOptionBodySchema.transform(toShippingOptionFields);

const changeItemSchema = z.object({
  id: idSchema,
  quantity: z.number().int().positive(),
  reason: optionalString(200),
  note: optionalString(1000),
});

const changeItemsSchema = z
  .array(changeItemSchema)
  .min(1)
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      if (seen.has(item.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate item: ${item.id}`,
          path: [index, "id"],
        });
      }
      seen.add(item.id);
    });
  });

const receiveItemSchema = z
  .object({
    id: idSchema,
    quantity: z.number().int().min(0),
    damaged_quantity: z.number().int().min(0).optional(),
  })
  .refine(
    (value) =>
      value.damaged_quantity === undefined ||
      value.damaged_quantity <= value.quantity,
    { message: "damaged_quantity must not exceed quantity" }
  );

const receiveBodySchema = z.object({
  items: z.array(receiveItemSchema).min(1),
});

function toReceiveInput(input: z.output<typeof receiveBodySchema>) {
  return {
    items: input.items.map((item) => ({
      id: item.id,
      quantity: item.quantity,
      damagedQuantity: item.damaged_quantity ?? 0,
    })),
  };
}

const refundFields = {
  amount: z.number().int().positive(),
  payment_id: optionalIdSchema,
  idempotency_key: optionalString(255),
  metadata: optionalMetadataSchema,
};

const refundBodySchema = z.object(refundFields);

function toRefundInput(body: z.output<typeof refundBodySchema>) {
  return {
    amount: body.amount,
    ...(body.payment_id !== undefined ? { paymentId: body.payment_id } : {}),
    ...(body.idempotency_key !== undefined
      ? { idempotencyKey: body.idempotency_key }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  };
}

const createChangeBodySchema = z.object({
  items: changeItemsSchema,
  metadata: optionalMetadataSchema,
});

function toCreateChangeInput(body: z.output<typeof createChangeBodySchema>) {
  return {
    items: body.items,
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  };
}

export const createReturnSchema =
  createChangeBodySchema.transform(toCreateChangeInput);

export const receiveReturnSchema = receiveBodySchema.transform(toReceiveInput);

export const refundReturnSchema = refundBodySchema.transform(toRefundInput);

const createClaimBodySchema = createChangeBodySchema.extend({
  type: z
    .enum(CLAIM_TYPES)
    .nullable()
    .optional()
    .transform((value) => value ?? undefined),
});

export const createClaimSchema = createClaimBodySchema.transform((body) => ({
  ...toCreateChangeInput(body),
  type: body.type ?? "refund",
}));

export const receiveClaimSchema = receiveBodySchema.transform(toReceiveInput);

export const refundClaimSchema = refundBodySchema.transform(toRefundInput);

export const createExchangeSchema = z
  .object({
    return_items: changeItemsSchema,
    additional_items: z
      .array(
        z.object({
          variant_id: idSchema,
          quantity: z.number().int().positive(),
        })
      )
      .optional(),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    returnItems: body.return_items,
    ...(body.additional_items !== undefined
      ? {
          additionalItems: body.additional_items.map((item) => ({
            variantId: item.variant_id,
            quantity: item.quantity,
          })),
        }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const receiveExchangeSchema =
  receiveBodySchema.transform(toReceiveInput);

export const refundExchangeSchema = refundBodySchema.transform(toRefundInput);

export type CreateFulfillmentInput = z.output<
  typeof createFulfillmentSchema
>;
export type ShipFulfillmentInput = z.output<typeof shipFulfillmentSchema>;
export type CreateFulfillmentSetInput = z.output<
  typeof createFulfillmentSetSchema
>;
export type CreateServiceZoneInput = z.output<typeof createServiceZoneSchema>;
export type CreateShippingProfileInput = z.output<
  typeof createShippingProfileSchema
>;
export type CreateShippingOptionTypeInput = z.output<
  typeof createShippingOptionTypeSchema
>;
export type CreateShippingOptionInput = z.output<
  typeof createShippingOptionSchema
>;
export type UpdateShippingOptionInput = z.output<
  typeof updateShippingOptionSchema
>;
export type CreateReturnInput = z.output<typeof createReturnSchema>;
export type ReceiveReturnInput = z.output<typeof receiveReturnSchema>;
export type RefundReturnInput = z.output<typeof refundReturnSchema>;
export type CreateClaimInput = z.output<typeof createClaimSchema>;
export type ReceiveClaimInput = z.output<typeof receiveClaimSchema>;
export type RefundClaimInput = z.output<typeof refundClaimSchema>;
export type CreateExchangeInput = z.output<typeof createExchangeSchema>;
export type ReceiveExchangeInput = z.output<typeof receiveExchangeSchema>;
export type RefundExchangeInput = z.output<typeof refundExchangeSchema>;
