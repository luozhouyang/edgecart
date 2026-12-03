import type { InferSelectModel } from "drizzle-orm";
import type { translation } from "../schemas/translation";
import type { Metadata } from "../common/metadata";

export type TranslationRow = InferSelectModel<typeof translation>;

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

export function toTranslationDTO(row: TranslationRow): TranslationDTO {
  return {
    id: row.id,
    entity_type: row.entityType,
    entity_id: row.entityId,
    locale: row.locale,
    field: row.field,
    value: row.value,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
