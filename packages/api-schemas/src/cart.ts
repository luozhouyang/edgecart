import { z } from "zod";
import {
  idSchema,
  optionalBoolean,
  optionalIdSchema,
  optionalMetadataSchema,
  optionalString,
  requiredString,
} from "./common";

const clearableString = (maxLength: number) =>
  z
    .string()
    .trim()
    .max(maxLength)
    .nullable()
    .optional()
    .transform((value) => (value === "" ? null : value));

const cartAddressInputSchema = z
  .object({
    company: clearableString(200),
    first_name: clearableString(100),
    last_name: clearableString(100),
    address_1: clearableString(500),
    address_2: clearableString(500),
    city: clearableString(100),
    country_code: clearableString(2),
    province: clearableString(100),
    postal_code: clearableString(32),
    phone: clearableString(32),
    metadata: optionalMetadataSchema,
  })
  .transform((address) => ({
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
      ? {
          countryCode:
            address.country_code === null
              ? null
              : address.country_code.toUpperCase(),
        }
      : {}),
    ...(address.province !== undefined ? { province: address.province } : {}),
    ...(address.postal_code !== undefined
      ? { postalCode: address.postal_code }
      : {}),
    ...(address.phone !== undefined ? { phone: address.phone } : {}),
    ...(address.metadata !== undefined ? { metadata: address.metadata } : {}),
  }));

export const createCartSchema = z
  .object({
    region_id: optionalIdSchema,
    customer_id: optionalIdSchema,
    email: optionalString(320),
    currency_code: optionalString(3),
    locale: optionalString(35),
    sales_channel_id: optionalIdSchema,
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    ...(body.region_id !== undefined ? { regionId: body.region_id } : {}),
    ...(body.customer_id !== undefined
      ? { customerId: body.customer_id }
      : {}),
    ...(body.email !== undefined ? { email: body.email } : {}),
    ...(body.currency_code !== undefined
      ? { currencyCode: body.currency_code }
      : {}),
    ...(body.locale !== undefined ? { locale: body.locale } : {}),
    ...(body.sales_channel_id !== undefined
      ? { salesChannelId: body.sales_channel_id }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const updateCartSchema = z
  .object({
    email: clearableString(320),
    locale: clearableString(35),
    customer_id: clearableString(64),
    region_id: clearableString(64),
    metadata: optionalMetadataSchema,
    shipping_address: cartAddressInputSchema.nullable().optional(),
    billing_address: cartAddressInputSchema.nullable().optional(),
  })
  .transform((body) => ({
    ...(body.email !== undefined ? { email: body.email } : {}),
    ...(body.locale !== undefined ? { locale: body.locale } : {}),
    ...(body.customer_id !== undefined
      ? { customerId: body.customer_id }
      : {}),
    ...(body.region_id !== undefined ? { regionId: body.region_id } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    ...(body.shipping_address !== undefined
      ? { shippingAddress: body.shipping_address }
      : {}),
    ...(body.billing_address !== undefined
      ? { billingAddress: body.billing_address }
      : {}),
  }));

export const addLineItemSchema = z
  .object({
    variant_id: requiredString(64),
    quantity: z.number().int().min(1).max(10_000).default(1),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    variantId: body.variant_id,
    quantity: body.quantity,
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const updateLineItemSchema = z.object({
  quantity: z.number().int().min(1).max(10_000),
});

export const shippingMethodSchema = z
  .object({
    name: optionalString(200),
    description: optionalString(500),
    amount: z.number().int().min(0).optional(),
    is_tax_inclusive: optionalBoolean(),
    shipping_option_id: optionalIdSchema,
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.amount !== undefined ? { amount: body.amount } : {}),
    isTaxInclusive: body.is_tax_inclusive ?? false,
    ...(body.shipping_option_id !== undefined
      ? { shippingOptionId: body.shipping_option_id }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const cartCustomerSchema = z
  .object({
    customer_id: clearableString(64),
    email: clearableString(320),
  })
  .transform((body) => ({
    ...(body.customer_id !== undefined
      ? { customerId: body.customer_id }
      : {}),
    ...(body.email !== undefined ? { email: body.email } : {}),
  }));

export const applyPromotionSchema = z.object({
  code: requiredString(64),
});

export type CartAddressInput = z.output<typeof cartAddressInputSchema>;
export type CreateCartInput = z.output<typeof createCartSchema>;
export type UpdateCartInput = z.output<typeof updateCartSchema>;
export type AddLineItemInput = z.output<typeof addLineItemSchema>;
export type UpdateLineItemInput = z.output<typeof updateLineItemSchema>;
export type ShippingMethodInput = z.output<typeof shippingMethodSchema>;
export type CartCustomerInput = z.output<typeof cartCustomerSchema>;

export type ApplyPromotionInput = z.output<typeof applyPromotionSchema>;
