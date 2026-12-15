import { z } from "zod";
import {
  idSchema,
  nullableString,
  optionalIdSchema,
  optionalMetadataSchema,
  optionalString,
  requiredString,
} from "./common";

/**
 * Request bodies for the order edit endpoints. Edits stage their changes on a
 * hidden working cart; these schemas validate the wire shape only, business
 * rules (editable status, fulfilled quantity floors, expected version) are
 * enforced by the commerce-orders services.
 */

const orderEditAddressSchema = z.object({
  company: nullableString(200),
  firstName: nullableString(100),
  lastName: nullableString(100),
  address1: nullableString(500),
  address2: nullableString(500),
  city: nullableString(100),
  countryCode: nullableString(2).transform((value) =>
    value === null || value === undefined ? value : value.toUpperCase()
  ),
  province: nullableString(100),
  postalCode: nullableString(32),
  phone: nullableString(32),
  metadata: optionalMetadataSchema,
});

const addItemActionSchema = z.object({
  action: z.literal("add_item"),
  variantId: idSchema,
  quantity: z.number().int().min(1).max(10_000).default(1),
});

const setQuantityActionSchema = z.object({
  action: z.literal("set_quantity"),
  itemId: idSchema,
  // Zero is allowed so an admin can stage a full removal through the same
  // action; confirmation still rejects it if the line has fulfilled units.
  quantity: z.number().int().min(0).max(10_000),
});

const removeItemActionSchema = z.object({
  action: z.literal("remove_item"),
  itemId: idSchema,
});

const setShippingMethodActionSchema = z.object({
  action: z.literal("set_shipping_method"),
  shippingOptionId: optionalIdSchema,
  name: optionalString(200),
  amount: z.number().int().min(0).optional(),
  isTaxInclusive: z.boolean().default(false),
});

const removeShippingMethodActionSchema = z.object({
  action: z.literal("remove_shipping_method"),
});

const setShippingAddressActionSchema = z.object({
  action: z.literal("set_shipping_address"),
  address: orderEditAddressSchema,
});

const setBillingAddressActionSchema = z.object({
  action: z.literal("set_billing_address"),
  address: orderEditAddressSchema,
});

const setEmailActionSchema = z.object({
  action: z.literal("set_email"),
  email: requiredString(320),
});

const applyPromotionActionSchema = z.object({
  action: z.literal("apply_promotion"),
  code: requiredString(64),
});

const removePromotionActionSchema = z.object({
  action: z.literal("remove_promotion"),
  promotionId: idSchema,
});

/** Body of `POST /order-edits/:id/actions`. */
export const orderEditActionSchema = z.discriminatedUnion("action", [
  addItemActionSchema,
  setQuantityActionSchema,
  removeItemActionSchema,
  setShippingMethodActionSchema,
  removeShippingMethodActionSchema,
  setShippingAddressActionSchema,
  setBillingAddressActionSchema,
  setEmailActionSchema,
  applyPromotionActionSchema,
  removePromotionActionSchema,
]);

/** Body of `POST /order-edits/:id/confirm`. */
export const confirmOrderEditSchema = z.object({
  expectedVersion: z.number().int().min(1),
  /** Cart snapshot the admin acted on; stale snapshots conflict. */
  expectedCartUpdatedAt: z.string().max(40).optional(),
  /** Required when changing addresses after a fulfillment shipped. */
  acknowledgeShippedAddressChange: z.boolean().optional(),
  /** replays the stored response for a retried confirm. */
  idempotencyKey: optionalString(255),
});

export type OrderEditActionInput = z.output<typeof orderEditActionSchema>;
export type ConfirmOrderEditInput = z.output<typeof confirmOrderEditSchema>;
