import { z } from "zod";
import {
  isoDateSchema,
  nullableIdSchema,
  optionalIdSchema,
  optionalMetadataSchema,
  optionalString,
  positiveIntSchema,
  requiredString,
} from "./common";

/**
 * Admin gift card issuance. Amounts are integer minor units; the currency is
 * normalized to the lowercase form the database stores.
 */
export const createGiftCardSchema = z.object({
  amount: positiveIntSchema,
  currencyCode: requiredString(3).transform((value) => value.toLowerCase()),
  customerId: optionalIdSchema,
  expiresAt: isoDateSchema.nullable().optional(),
  orderId: optionalIdSchema,
  lineItemId: optionalIdSchema,
  sequence: z.number().int().min(0).optional(),
  idempotencyKey: optionalString(255),
  metadata: optionalMetadataSchema,
});

/** Customer, expiry and metadata are the mutable parts of an issued card. */
export const updateGiftCardSchema = z.object({
  customerId: nullableIdSchema,
  expiresAt: isoDateSchema.nullable().optional(),
  metadata: optionalMetadataSchema,
});

/**
 * Action bodies are optional in the wire protocol; the schemas document the
 * accepted (empty) shape and keep request validation consistent.
 */
export const disableGiftCardSchema = z.object({}).strict();
export const regenerateGiftCardCodeSchema = z.object({}).strict();
export const revealGiftCardCodeSchema = z.object({}).strict();

export type CreateGiftCardInput = z.output<typeof createGiftCardSchema>;
export type UpdateGiftCardInput = z.output<typeof updateGiftCardSchema>;
export type DisableGiftCardInput = z.output<typeof disableGiftCardSchema>;
export type RegenerateGiftCardCodeInput = z.output<
  typeof regenerateGiftCardCodeSchema
>;
export type RevealGiftCardCodeInput = z.output<typeof revealGiftCardCodeSchema>;
