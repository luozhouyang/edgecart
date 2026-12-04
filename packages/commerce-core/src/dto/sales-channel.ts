import type { InferSelectModel } from "drizzle-orm";
import type { SalesChannelDTO } from "@edgecart/contract";
import type { salesChannel } from "../schemas/sales-channel";

export type SalesChannelRow = InferSelectModel<typeof salesChannel>;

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
