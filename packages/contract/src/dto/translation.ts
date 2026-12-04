import type { Metadata } from "../common/metadata";

export type TranslationEntityType =
  | "product"
  | "product_variant"
  | "product_collection"
  | "product_category";

export interface TranslationDTO {
  id: string;
  entity_type: string;
  entity_id: string;
  locale: string;
  field: string;
  value: string;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}
