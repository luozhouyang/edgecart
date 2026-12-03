import type { InferSelectModel } from "drizzle-orm";
import type { apiKey } from "../schemas/api-key";
import type { ApiKeyType } from "../schemas/api-key";

export type ApiKeyRow = InferSelectModel<typeof apiKey>;

export interface ApiKeyDTO {
  id: string;
  title: string;
  type: ApiKeyType;
  redacted: string;
  last_used_at: string | null;
  created_by: string;
  revoked_at: string | null;
  sales_channel_ids: string[];
  created_at: string;
  updated_at: string;
}

export interface ApiKeyCreatedDTO extends ApiKeyDTO {
  /** Raw token. Returned only once, at creation time. */
  token: string;
}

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
