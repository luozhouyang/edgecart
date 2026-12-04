import { z } from "zod";
import {
  metadataSchema,
  optionalIdSchema,
  optionalMetadataSchema,
  optionalString,
} from "./common";

const amountFields = {
  amount: z.number().int().positive().optional(),
  idempotency_key: optionalString(255),
  metadata: optionalMetadataSchema,
};

export const capturePaymentSchema = z
  .object({
    amount: z.number().int().positive().optional(),
    idempotency_key: optionalString(255),
  })
  .transform((body) => ({
    ...(body.amount !== undefined ? { amount: body.amount } : {}),
    ...(body.idempotency_key !== undefined
      ? { idempotencyKey: body.idempotency_key }
      : {}),
  }));

export const refundPaymentSchema = z.object(amountFields).transform((body) => ({
  ...(body.amount !== undefined ? { amount: body.amount } : {}),
  ...(body.idempotency_key !== undefined
    ? { idempotencyKey: body.idempotency_key }
    : {}),
  ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
}));

export const createPaymentCollectionSchema = z
  .object({
    cart_id: optionalIdSchema,
    order_id: optionalIdSchema,
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    ...(body.cart_id !== undefined ? { cartId: body.cart_id } : {}),
    ...(body.order_id !== undefined ? { orderId: body.order_id } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const createPaymentSessionSchema = z
  .object({
    provider_id: optionalIdSchema,
    data: metadataSchema.optional(),
    context: metadataSchema.optional(),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    providerId: body.provider_id ?? "manual",
    ...(body.data !== undefined ? { data: body.data } : {}),
    ...(body.context !== undefined ? { context: body.context } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export type CapturePaymentInput = z.output<typeof capturePaymentSchema>;
export type RefundPaymentInput = z.output<typeof refundPaymentSchema>;
export type CreatePaymentCollectionInput = z.output<
  typeof createPaymentCollectionSchema
>;
export type CreatePaymentSessionInput = z.output<
  typeof createPaymentSessionSchema
>;
