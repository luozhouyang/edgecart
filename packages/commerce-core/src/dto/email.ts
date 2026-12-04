import type { InferSelectModel } from "drizzle-orm";
import type { EmailDeliveryDTO } from "@edgecart/contract";
import type { emailDelivery } from "../schemas/email";

export type EmailDeliveryRow = InferSelectModel<typeof emailDelivery>;

export function toEmailDeliveryDTO(
  row: EmailDeliveryRow
): EmailDeliveryDTO {
  return {
    id: row.id,
    store_id: row.storeId,
    order_id: row.orderId,
    template: row.template,
    recipient: row.recipient,
    status: row.status,
    attempts: row.attempts,
    next_attempt_at: row.nextAttemptAt.toISOString(),
    last_attempt_at: row.lastAttemptAt
      ? row.lastAttemptAt.toISOString()
      : null,
    sent_at: row.sentAt ? row.sentAt.toISOString() : null,
    provider: row.provider ?? null,
    provider_message_id: row.providerMessageId ?? null,
    error: row.error ?? null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
