import type { InferSelectModel } from "drizzle-orm";
import type { TranslationDTO } from "@edgecart/contract";
import type { translation } from "../schemas/translation";

export type TranslationRow = InferSelectModel<typeof translation>;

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
