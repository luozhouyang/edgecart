import { z } from "zod";
import {
  metadataSchema,
  optionalIdSchema,
  optionalMetadataSchema,
  optionalString,
} from "./common";

const amountFields = {
  amount: z.number().int().positive().optional(),
  idempotencyKey: optionalString(255),
  metadata: optionalMetadataSchema,
};

export const capturePaymentSchema = z.object({
  amount: z.number().int().positive().optional(),
  idempotencyKey: optionalString(255),
});

/**
 * Admin-recorded offline payment. The amount is required because the admin
 * decides how much money changed hands; there is no provider to infer it.
 */
export const manualPaymentSchema = z.object({
  amount: z.number().int().positive(),
  idempotencyKey: optionalString(255),
});

export const refundPaymentSchema = z.object(amountFields);

export const createPaymentCollectionSchema = z.object({
  cartId: optionalIdSchema,
  orderId: optionalIdSchema,
  metadata: optionalMetadataSchema,
});

export const createPaymentSessionSchema = z.object({
  providerId: z.string().trim().min(1).max(64).default("manual"),
  data: metadataSchema.optional(),
  context: metadataSchema.optional(),
  metadata: optionalMetadataSchema,
});

export type CapturePaymentInput = z.output<typeof capturePaymentSchema>;
export type ManualPaymentInput = z.output<typeof manualPaymentSchema>;
export type RefundPaymentInput = z.output<typeof refundPaymentSchema>;
export type CreatePaymentCollectionInput = z.output<
  typeof createPaymentCollectionSchema
>;
export type CreatePaymentSessionInput = z.output<
  typeof createPaymentSessionSchema
>;
