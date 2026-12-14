import { z } from "zod";
import {
  isoDateSchema,
  optionalIdSchema,
  optionalMetadataSchema,
  optionalString,
  positiveIntSchema,
} from "./common";

/**
 * Admin gift card issuance. Amounts are integer minor units; the currency is
 * normalized to lowercase and must be a three-letter ISO code. The domain
 * layer additionally verifies that the currency exists and is enabled for the
 * store.
 */
export const createGiftCardSchema = z.object({
  amount: positiveIntSchema,
  currencyCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/, "currencyCode must be a three-letter ISO code")
    .transform((value) => value.toLowerCase()),
  customerId: optionalIdSchema,
  expiresAt: isoDateSchema.nullable().optional(),
  orderId: optionalIdSchema,
  lineItemId: optionalIdSchema,
  sequence: z.number().int().min(0).optional(),
  idempotencyKey: optionalString(255),
  metadata: optionalMetadataSchema,
});

export type CreateGiftCardInput = z.output<typeof createGiftCardSchema>;
