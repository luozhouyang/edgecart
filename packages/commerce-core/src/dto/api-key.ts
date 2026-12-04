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
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    createdBy: row.createdBy,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    salesChannelIds: salesChannelIds,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
