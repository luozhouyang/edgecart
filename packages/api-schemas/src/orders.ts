import { z } from "zod";
import { CLAIM_TYPES, SHIPPING_OPTION_PRICE_TYPES } from "@edgecart/contract";
import {
  idSchema,
  metadataSchema,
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
  trackingNumber: requiredString(200),
  trackingUrl: optionalString(500),
  labelUrl: optionalString(500),
});

const deliveryAddressSchema = z.object({
  company: optionalString(120),
  firstName: optionalString(120),
  lastName: optionalString(120),
  address1: optionalString(200),
  address2: optionalString(200),
  city: optionalString(120),
  countryCode: optionalString(2),
  province: optionalString(120),
  postalCode: optionalString(40),
  phone: optionalString(40),
});

export const createFulfillmentSchema = z
  .object({
    items: z.array(fulfillmentItemSchema).min(1),
    labels: z.array(fulfillmentLabelSchema).default([]),
    locationId: optionalIdSchema,
    shippingOptionId: optionalIdSchema,
    providerId: optionalIdSchema,
    requiresShipping: z.boolean().default(true),
    data: metadataSchema.optional(),
    metadata: optionalMetadataSchema,
    deliveryAddress: deliveryAddressSchema.optional(),
  })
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
    trackingNumbers: z.array(z.string().trim().min(1)).optional(),
    markedShippedBy: optionalString(120),
  })
  .transform((body) => {
    const labels: {
      trackingNumber: string;
      trackingUrl?: string;
      labelUrl?: string;
    }[] =
      body.labels && body.labels.length > 0
        ? body.labels
        : (body.trackingNumbers ?? []).map((trackingNumber) => ({
            trackingNumber,
          }));

    return {
      labels: labels.map((label) => ({
        trackingNumber: label.trackingNumber,
        ...(label.trackingUrl !== undefined
          ? { trackingUrl: label.trackingUrl }
          : {}),
        ...(label.labelUrl !== undefined ? { labelUrl: label.labelUrl } : {}),
      })),
      ...(body.markedShippedBy !== undefined
        ? { markedShippedBy: body.markedShippedBy }
        : {}),
    };
  })
  .superRefine((input, ctx) => {
    if (input.labels.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "labels or trackingNumbers are required",
        path: ["labels"],
      });
    }
  });

export const createFulfillmentSetSchema = z.object({
  name: requiredString(120),
  type: z.string().trim().max(60).default("shipping"),
  metadata: optionalMetadataSchema,
});

const geoZoneSchema = z.object({
  type: optionalString(),
  countryCode: optionalString(2),
});

export const createServiceZoneSchema = z.object({
  name: requiredString(120),
  fulfillmentSetId: idSchema,
  geoZones: z.array(geoZoneSchema).optional(),
  metadata: optionalMetadataSchema,
});

export const createShippingProfileSchema = z.object({
  name: requiredString(120),
  type: z.string().trim().max(60).default("default"),
  metadata: optionalMetadataSchema,
});

export const createShippingOptionTypeSchema = z.object({
  label: requiredString(120),
  code: requiredString(60),
  description: optionalString(500),
  metadata: optionalMetadataSchema,
});

const shippingOptionPriceSchema = z.object({
  currencyCode: requiredString(3),
  regionId: optionalIdSchema,
  amount: z.number().int().min(0),
});

const shippingOptionFields = {
  priceType: z
    .enum(SHIPPING_OPTION_PRICE_TYPES)
    .nullable()
    .transform((value) => value ?? undefined)
    .optional(),
  data: metadataSchema.optional(),
  serviceZoneId: optionalIdSchema,
  shippingProfileId: optionalIdSchema,
  providerId: optionalIdSchema,
  shippingOptionTypeId: optionalIdSchema,
  metadata: optionalMetadataSchema,
  prices: z.array(shippingOptionPriceSchema).optional(),
};

export const createShippingOptionSchema = z.object({
  ...shippingOptionFields,
  name: requiredString(120),
});

export const updateShippingOptionSchema = z.object({
  ...shippingOptionFields,
  name: optionalString(120),
});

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
    damagedQuantity: z.number().int().min(0).default(0),
  })
  .refine((value) => value.damagedQuantity <= value.quantity, {
    message: "damagedQuantity must not exceed quantity",
  });

const receiveBodySchema = z.object({
  items: z.array(receiveItemSchema).min(1),
});

const refundBodySchema = z.object({
  amount: z.number().int().positive(),
  paymentId: optionalIdSchema,
  idempotencyKey: optionalString(255),
  metadata: optionalMetadataSchema,
});

const createChangeBodySchema = z.object({
  items: changeItemsSchema,
  metadata: optionalMetadataSchema,
});

export const createReturnSchema = createChangeBodySchema;

export const receiveReturnSchema = receiveBodySchema;

export const refundReturnSchema = refundBodySchema;

const createClaimBodySchema = createChangeBodySchema.extend({
  type: z.enum(CLAIM_TYPES).default("refund"),
});

export const createClaimSchema = createClaimBodySchema;

export const receiveClaimSchema = receiveBodySchema;

export const refundClaimSchema = refundBodySchema;

export const createExchangeSchema = z.object({
  returnItems: changeItemsSchema,
  additionalItems: z
    .array(
      z.object({
        variantId: idSchema,
        quantity: z.number().int().positive(),
      })
    )
    .optional(),
  metadata: optionalMetadataSchema,
});

export const receiveExchangeSchema = receiveBodySchema;

export const refundExchangeSchema = refundBodySchema;

// --- draft orders ----------------------------------------------------------

/**
 * Body of `POST /orders/drafts`. Drafts share the cart input shape, but the
 * hidden cart metadata is owned by the service, never by the caller.
 */
export const createDraftOrderSchema = z.object({
  regionId: optionalIdSchema,
  customerId: optionalIdSchema,
  salesChannelId: optionalIdSchema,
  currencyCode: optionalString(3),
  locale: optionalString(35),
  email: optionalString(320),
});

/** Body of `POST /orders/drafts/:id/items`. */
export const createDraftOrderItemSchema = z.object({
  variantId: idSchema,
  quantity: z.number().int().min(1).max(10_000).default(1),
  metadata: optionalMetadataSchema,
});

/** Body of `POST /orders/drafts/:id/items/:lineId`. */
export const updateDraftOrderItemSchema = z.object({
  quantity: z.number().int().min(1).max(10_000),
});

/** Body of `POST /orders/drafts/:id/region`. */
export const updateDraftOrderRegionSchema = z.object({
  regionId: z.string().trim().max(64).nullable(),
});

/** Body of `POST /orders/drafts/:id/convert`. */
export const convertDraftOrderSchema = z.object({
  payment: z.enum(["manual", "pending"]),
  noNotification: z.boolean().optional(),
  idempotencyKey: optionalString(255),
  /** Cart snapshot the admin converted; a stale snapshot conflicts. */
  expectedCartUpdatedAt: z.iso.datetime({ offset: true }).optional(),
});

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
export type CreateDraftOrderInput = z.output<typeof createDraftOrderSchema>;
export type CreateDraftOrderItemInput = z.output<
  typeof createDraftOrderItemSchema
>;
export type UpdateDraftOrderItemInput = z.output<
  typeof updateDraftOrderItemSchema
>;
export type UpdateDraftOrderRegionInput = z.output<
  typeof updateDraftOrderRegionSchema
>;
export type ConvertDraftOrderInput = z.output<
  typeof convertDraftOrderSchema
>;
