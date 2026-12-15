import type { MetadataValue } from "../common/metadata";

/**
 * Runtime enumerations shared by the HTTP schemas, domain services, and
 * clients. The values mirror the validation module in
 * `@edgecart/commerce-core`.
 */
export const METAFIELD_TYPES = [
  "single_line_text",
  "multi_line_text",
  "integer",
  "decimal",
  "boolean",
  "date",
  "date_time",
  "url",
  "json",
  "list.single_line_text",
  "list.integer",
  "list.decimal",
] as const;
export type MetafieldType = (typeof METAFIELD_TYPES)[number];

export const METAFIELD_OWNER_TYPES = [
  "product",
  "product_variant",
  "collection",
  "category",
  "customer",
  "order",
  "store",
] as const;
export type MetafieldOwnerType = (typeof METAFIELD_OWNER_TYPES)[number];

export const METAFIELD_STOREFRONT_VISIBILITIES = ["none", "public"] as const;
export type MetafieldStorefrontVisibility =
  (typeof METAFIELD_STOREFRONT_VISIBILITIES)[number];

export interface MetafieldValidations {
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  minItems?: number;
  maxItems?: number;
  regex?: string;
  choices?: string[];
}

export type MetafieldValue = MetadataValue;

export interface MetafieldDefinitionDTO {
  id: string;
  ownerType: MetafieldOwnerType;
  namespace: string;
  key: string;
  name: string;
  description: string | null;
  type: MetafieldType;
  validations: MetafieldValidations | null;
  storefrontVisibility: MetafieldStorefrontVisibility;
  /** Active values currently stored for this definition. */
  valueCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MetafieldDTO {
  id: string;
  definitionId: string;
  ownerType: MetafieldOwnerType;
  ownerId: string;
  namespace: string;
  key: string;
  name: string;
  description: string | null;
  type: MetafieldType;
  validations: MetafieldValidations | null;
  storefrontVisibility: MetafieldStorefrontVisibility;
  value: MetafieldValue;
  createdAt: string;
  updatedAt: string;
}

export interface CreateMetafieldDefinitionRequest {
  ownerType: MetafieldOwnerType;
  namespace: string;
  key: string;
  name: string;
  description?: string;
  type: MetafieldType;
  validations?: MetafieldValidations | null;
  storefrontVisibility?: MetafieldStorefrontVisibility;
}

export interface UpdateMetafieldDefinitionRequest {
  name?: string;
  description?: string | null;
  namespace?: string;
  key?: string;
  type?: MetafieldType;
  validations?: MetafieldValidations | null;
  storefrontVisibility?: MetafieldStorefrontVisibility;
}

export interface UpsertMetafieldValueRequest {
  definitionId: string;
  value: MetafieldValue;
}

export interface UpsertMetafieldsRequest {
  ownerType: MetafieldOwnerType;
  ownerId: string;
  values: UpsertMetafieldValueRequest[];
}
