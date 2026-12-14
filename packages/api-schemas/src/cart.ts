import { z } from "zod";
import {
  idSchema,
  optionalMetadataSchema,
  optionalIdSchema,
  optionalString,
  requiredString,
} from "./common";

const clearableString = (maxLength: number) =>
  z
    .string()
    .trim()
    .max(maxLength)
    .nullable()
    .transform((value) => (value === "" ? null : value))
    .optional();

const cartAddressInputSchema = z.object({
  company: clearableString(200),
  firstName: clearableString(100),
  lastName: clearableString(100),
  address1: clearableString(500),
  address2: clearableString(500),
  city: clearableString(100),
  countryCode: clearableString(2)
    .transform((value) =>
      value === null || value === undefined ? value : value.toUpperCase()
    )
    .optional(),
  province: clearableString(100),
  postalCode: clearableString(32),
  phone: clearableString(32),
  metadata: optionalMetadataSchema,
});

export const createCartSchema = z.object({
  regionId: optionalIdSchema,
  customerId: optionalIdSchema,
  email: optionalString(320),
  currencyCode: optionalString(3),
  locale: optionalString(35),
  salesChannelId: optionalIdSchema,
  metadata: optionalMetadataSchema,
});

export const updateCartSchema = z.object({
  email: clearableString(320),
  locale: clearableString(35),
  customerId: clearableString(64),
  regionId: clearableString(64),
  metadata: optionalMetadataSchema,
  shippingAddress: cartAddressInputSchema.nullable().optional(),
  billingAddress: cartAddressInputSchema.nullable().optional(),
});

export const addLineItemSchema = z.object({
  variantId: requiredString(64),
  quantity: z.number().int().min(1).max(10_000).default(1),
  metadata: optionalMetadataSchema,
});

export const updateLineItemSchema = z.object({
  quantity: z.number().int().min(1).max(10_000),
});

export const shippingMethodSchema = z.object({
  name: optionalString(200),
  description: optionalString(500),
  amount: z.number().int().min(0).optional(),
  isTaxInclusive: z.boolean().default(false),
  shippingOptionId: optionalIdSchema,
  metadata: optionalMetadataSchema,
});

export const cartCustomerSchema = z.object({
  customerId: clearableString(64),
  email: clearableString(320),
});

export const applyPromotionSchema = z.object({
  code: requiredString(64),
});

export const redeemGiftCardSchema = z.object({
  cartId: requiredString(64),
  code: requiredString(64),
  /** Defaults to everything left on the cart; capped by balance and total. */
  amount: z.number().int().positive().optional(),
  idempotencyKey: optionalString(255),
});

export type CartAddressInput = z.output<typeof cartAddressInputSchema>;
export type CreateCartInput = z.output<typeof createCartSchema>;
export type UpdateCartInput = z.output<typeof updateCartSchema>;
export type AddLineItemInput = z.output<typeof addLineItemSchema>;
export type UpdateLineItemInput = z.output<typeof updateLineItemSchema>;
export type ShippingMethodInput = z.output<typeof shippingMethodSchema>;
export type CartCustomerInput = z.output<typeof cartCustomerSchema>;

export type ApplyPromotionInput = z.output<typeof applyPromotionSchema>;

export type RedeemGiftCardInput = z.output<typeof redeemGiftCardSchema>;
