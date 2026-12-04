import type { InferSelectModel } from "drizzle-orm";
import type { TranslationDTO } from "@edgecart/contract";
import type { translation } from "../schemas/translation";

export type TranslationRow = InferSelectModel<typeof translation>;

export function toTranslationDTO(row: TranslationRow): TranslationDTO {
  return {
    id: row.id,
    entityType: row.entityType,
    entityId: row.entityId,
    locale: row.locale,
    field: row.field,
    value: row.value,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
