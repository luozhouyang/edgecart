import { z } from "zod";
import type { Metadata, MetadataValue } from "@edgecart/contract";

/**
 * Runtime request schemas for the public HTTP API.
 *
 * These schemas validate the wire shape (snake_case) and the same basic
 * constraints the domain parsers apply. Domain packages remain responsible
 * for normalization (camelCase inputs) and database-backed business rules.
 */

export const metadataValueSchema: z.ZodType<MetadataValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.record(z.string(), metadataValueSchema),
    z.array(metadataValueSchema),
  ])
);

export const metadataSchema: z.ZodType<Metadata> = z.record(
  z.string(),
  metadataValueSchema
);

/** Optional metadata; `null` is treated as absent like the domain parsers. */
export const optionalMetadataSchema = metadataSchema
  .nullable()
  .optional()
  .transform((value) => value ?? undefined);

export function requiredString(maxLength: number) {
  return z.string().trim().min(1).max(maxLength);
}

/** Optional string: `null` is treated as absent, values are trimmed. */
export function optionalString(maxLength?: number) {
  const base = maxLength === undefined
    ? z.string().trim()
    : z.string().trim().max(maxLength);
  return base
    .nullable()
    .optional()
    .transform((value) => value ?? undefined);
}

/** Optional nullable string: update payloads use `null` to clear a field. */
export function nullableString(maxLength?: number) {
  return maxLength === undefined
    ? z.string().trim().nullable().optional()
    : z.string().trim().max(maxLength).nullable().optional();
}

export const idSchema = requiredString(64);
export const optionalIdSchema = optionalString(64);
export const nullableIdSchema = nullableString(64);

export function optionalNumber() {
  return z
    .number()
    .finite()
    .nullable()
    .optional()
    .transform((value) => value ?? undefined);
}

export function optionalBoolean() {
  return z
    .boolean()
    .nullable()
    .optional()
    .transform((value) => value ?? undefined);
}

export const positiveIntSchema = z.number().int().positive();
export const nonNegativeIntSchema = z.number().int().min(0);

export const isoDateSchema = z
  .string()
  .max(40)
  .refine((value) => !Number.isNaN(new Date(value).getTime()), {
    message: "must be a valid ISO date",
  });

export const stringArraySchema = z.array(z.string().trim().min(1));

export const nullableStringArraySchema = stringArraySchema
  .nullable()
  .optional();

export const metadataPatchSchema = metadataSchema.optional();
