import type { InferSelectModel } from "drizzle-orm";
import type { salesChannel } from "../schema/sales-channel";

export type SalesChannelRow = InferSelectModel<typeof salesChannel>;

export interface SalesChannelDTO {
  id: string;
  name: string;
  description: string | null;
  is_disabled: boolean;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export function toSalesChannelDTO(row: SalesChannelRow): SalesChannelDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    is_disabled: row.isDisabled,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
