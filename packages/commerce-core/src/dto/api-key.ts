import type { InferSelectModel } from "drizzle-orm";
import type { ApiKeyDTO } from "@edgecart/contract";
import type { apiKey } from "../schemas/api-key";

export type ApiKeyRow = InferSelectModel<typeof apiKey>;

export function toApiKeyDTO(
  row: ApiKeyRow,
  salesChannelIds: string[] = []
): ApiKeyDTO {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    redacted: row.redacted,
    last_used_at: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    created_by: row.createdBy,
    revoked_at: row.revokedAt ? row.revokedAt.toISOString() : null,
    sales_channel_ids: salesChannelIds,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
