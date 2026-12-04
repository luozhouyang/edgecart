import type { InferSelectModel } from "drizzle-orm";
import type { EmailDeliveryDTO } from "@edgecart/contract";
import type { emailDelivery } from "../schemas/email";

export type EmailDeliveryRow = InferSelectModel<typeof emailDelivery>;

export function toEmailDeliveryDTO(
  row: EmailDeliveryRow
): EmailDeliveryDTO {
  return {
    id: row.id,
    storeId: row.storeId,
    orderId: row.orderId,
    template: row.template,
    recipient: row.recipient,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt.toISOString(),
    lastAttemptAt: row.lastAttemptAt
      ? row.lastAttemptAt.toISOString()
      : null,
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    provider: row.provider ?? null,
    providerMessageId: row.providerMessageId ?? null,
    error: row.error ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
