import type { Metadata } from "../common/metadata";

export type TranslationEntityType =
  | "product"
  | "product_variant"
  | "product_collection"
  | "product_category";

export interface TranslationDTO {
  id: string;
  entityType: string;
  entityId: string;
  locale: string;
  field: string;
  value: string;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}
