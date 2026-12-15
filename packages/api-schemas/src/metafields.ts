import { z } from "zod";
import {
  METAFIELD_IDENTIFIER_PATTERN,
  MAX_METAFIELD_CHOICES,
  MAX_METAFIELD_CHOICE_LENGTH,
  MAX_METAFIELD_DESCRIPTION_LENGTH,
  MAX_METAFIELD_KEY_LENGTH,
  MAX_METAFIELD_LIST_ITEMS,
  MAX_METAFIELD_NAME_LENGTH,
  MAX_METAFIELD_NAMESPACE_LENGTH,
  MAX_METAFIELD_VALIDATIONS_BYTES,
  serializedMetafieldValueBytes,
} from "@edgecart/commerce-core";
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
const identifierSchema = (maxLength: number) =>
  z
    .string()
    .min(1)
    .max(maxLength)
    .regex(METAFIELD_IDENTIFIER_PATTERN, {
      message: "must match ^[a-z][a-z0-9_]*$",
    });

export const metafieldValidationsSchema = z
  .object({
    minLength: nonNegativeInteger.max(MAX_METAFIELD_VALIDATIONS_BYTES).optional(),
    maxLength: nonNegativeInteger.max(MAX_METAFIELD_VALIDATIONS_BYTES).optional(),
    min: finiteNumber.optional(),
    max: finiteNumber.optional(),
    minItems: nonNegativeInteger.max(MAX_METAFIELD_LIST_ITEMS).optional(),
    maxItems: nonNegativeInteger.max(MAX_METAFIELD_LIST_ITEMS).optional(),
    regex: z.string().max(256).optional(),
    choices: z
      .array(z.string().max(MAX_METAFIELD_CHOICE_LENGTH))
      .max(MAX_METAFIELD_CHOICES)
      .optional(),
  })
  .strict()
  .refine(
    (value) =>
      serializedMetafieldValueBytes(value) <= MAX_METAFIELD_VALIDATIONS_BYTES,
    { message: "validations are too large" }
  );

export const metafieldValueSchema = metadataValueSchema;

export const createMetafieldDefinitionSchema = z.object({
  ownerType: metafieldOwnerTypeSchema,
  namespace: identifierSchema(MAX_METAFIELD_NAMESPACE_LENGTH),
  key: identifierSchema(MAX_METAFIELD_KEY_LENGTH),
  name: requiredString(MAX_METAFIELD_NAME_LENGTH),
  description: optionalString(MAX_METAFIELD_DESCRIPTION_LENGTH),
  type: metafieldTypeSchema,
  validations: metafieldValidationsSchema.nullable().optional(),
  storefrontVisibility: metafieldStorefrontVisibilitySchema.default("none"),
});

const updateNameSchema = optionalString(MAX_METAFIELD_NAME_LENGTH)
  .refine((value) => value === undefined || value !== "", {
    message: "must be a non-empty string",
  })
  .optional();
const updateNamespaceSchema = identifierSchema(
  MAX_METAFIELD_NAMESPACE_LENGTH
).optional();
const updateKeySchema = identifierSchema(MAX_METAFIELD_KEY_LENGTH).optional();
const clearableDescriptionSchema = z
  .string()
  .trim()
  .max(MAX_METAFIELD_DESCRIPTION_LENGTH)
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
  namespace: optionalString(MAX_METAFIELD_NAMESPACE_LENGTH),
  key: optionalString(MAX_METAFIELD_KEY_LENGTH),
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
