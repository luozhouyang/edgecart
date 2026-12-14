import { z } from "zod";
import { MAX_GIFT_CARD_AMOUNT } from "@edgecart/commerce-core";
import {
  isoDateSchema,
  optionalIdSchema,
  optionalMetadataSchema,
  optionalString,
  positiveIntSchema,
} from "./common";

function futureDateSchema() {
  return isoDateSchema.refine(
    (value) => new Date(value).getTime() > Date.now(),
    { message: "expiresAt must be in the future" }
  );
}

/**
 * Admin gift card issuance. Amounts are integer minor units; the currency is
 * normalized to lowercase and must be a three-letter ISO code. The domain
 * layer additionally verifies that the currency exists and is enabled for the
 * store.
 */
export const createGiftCardSchema = z.object({
  amount: positiveIntSchema.max(MAX_GIFT_CARD_AMOUNT),
  currencyCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/, "currencyCode must be a three-letter ISO code")
    .transform((value) => value.toLowerCase()),
  customerId: optionalIdSchema,
  expiresAt: futureDateSchema().nullable().optional(),
  orderId: optionalIdSchema,
  lineItemId: optionalIdSchema,
  sequence: z.number().int().min(0).optional(),
  idempotencyKey: optionalString(255),
  metadata: optionalMetadataSchema,
});

export type CreateGiftCardInput = z.output<typeof createGiftCardSchema>;

export const extendGiftCardExpirySchema = z.object({
  expiresAt: futureDateSchema(),
});

export type ExtendGiftCardExpiryInput = z.output<
  typeof extendGiftCardExpirySchema
>;
