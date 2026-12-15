import { z } from "zod";
import {
  METAFIELD_OWNER_TYPES,
  METAFIELD_STOREFRONT_VISIBILITIES,
  METAFIELD_TYPES,
} from "@edgecart/contract";
import {
  idSchema,
  metadataValueSchema,
  optionalString,
  requiredString,
} from "./common";

export const metafieldOwnerTypeSchema = z.enum(METAFIELD_OWNER_TYPES);
export const metafieldTypeSchema = z.enum(METAFIELD_TYPES);
export const metafieldStorefrontVisibilitySchema = z.enum(
  METAFIELD_STOREFRONT_VISIBILITIES
);

const finiteNumber = z
  .number()
  .refine((value) => Number.isFinite(value), { message: "must be finite" });
const nonNegativeInteger = z.number().int().min(0);

export const metafieldValidationsSchema = z
  .object({
    minLength: nonNegativeInteger.optional(),
    maxLength: nonNegativeInteger.optional(),
    min: finiteNumber.optional(),
    max: finiteNumber.optional(),
    minItems: nonNegativeInteger.optional(),
    maxItems: nonNegativeInteger.optional(),
    regex: z.string().max(256).optional(),
    choices: z.array(z.string()).optional(),
  })
  .strict();

export const metafieldValueSchema = metadataValueSchema;

export const createMetafieldDefinitionSchema = z.object({
  ownerType: metafieldOwnerTypeSchema,
  namespace: requiredString(100),
  key: requiredString(100),
  name: requiredString(200),
  description: optionalString(2000),
  type: metafieldTypeSchema,
  validations: metafieldValidationsSchema.nullable().optional(),
  storefrontVisibility: metafieldStorefrontVisibilitySchema.default("none"),
});

const updateNameSchema = optionalString(200)
  .refine((value) => value === undefined || value !== "", {
    message: "must be a non-empty string",
  })
  .optional();
const updateNamespaceSchema = optionalString(100)
  .refine((value) => value === undefined || value !== "", {
    message: "must be a non-empty string",
  })
  .optional();
const updateKeySchema = optionalString(100)
  .refine((value) => value === undefined || value !== "", {
    message: "must be a non-empty string",
  })
  .optional();
const clearableDescriptionSchema = z
  .string()
  .trim()
  .max(2000)
  .nullable()
  .transform((value) => (value === "" ? null : value))
  .optional();

export const updateMetafieldDefinitionSchema = z.object({
  name: updateNameSchema,
  description: clearableDescriptionSchema,
  namespace: updateNamespaceSchema,
  key: updateKeySchema,
  type: metafieldTypeSchema.optional(),
  validations: metafieldValidationsSchema.nullable().optional(),
  storefrontVisibility: metafieldStorefrontVisibilitySchema.optional(),
});

const upsertMetafieldValueSchema = z.object({
  definitionId: idSchema,
  value: metafieldValueSchema,
});

export const upsertMetafieldsSchema = z.object({
  ownerType: metafieldOwnerTypeSchema,
  ownerId: idSchema,
  values: z.array(upsertMetafieldValueSchema).max(200),
});

export const listMetafieldsQuerySchema = z.object({
  ownerType: metafieldOwnerTypeSchema,
  ownerId: requiredString(64),
});

export const listMetafieldDefinitionsQuerySchema = z.object({
  ownerType: metafieldOwnerTypeSchema.optional(),
  namespace: optionalString(100),
  key: optionalString(100),
  q: optionalString(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
  order: optionalString(64),
});

export const deleteMetafieldDefinitionQuerySchema = z.object({
  force: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((value) => value === true || value === "true" || value === "1"),
});

export type CreateMetafieldDefinitionInput = z.output<
  typeof createMetafieldDefinitionSchema
>;
export type UpdateMetafieldDefinitionInput = z.output<
  typeof updateMetafieldDefinitionSchema
>;
export type UpsertMetafieldsInput = z.output<typeof upsertMetafieldsSchema>;
export type ListMetafieldsQuery = z.output<typeof listMetafieldsQuerySchema>;
export type ListMetafieldDefinitionsQuery = z.output<
  typeof listMetafieldDefinitionsQuerySchema
>;
