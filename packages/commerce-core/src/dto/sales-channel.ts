import type { InferSelectModel } from "drizzle-orm";
import type { SalesChannelDTO } from "@edgecart/contract";
import type { salesChannel } from "../schemas/sales-channel";

export type SalesChannelRow = InferSelectModel<typeof salesChannel>;

export function toSalesChannelDTO(row: SalesChannelRow): SalesChannelDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    isDisabled: row.isDisabled,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
