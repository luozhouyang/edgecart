import type { InferSelectModel } from "drizzle-orm";
import type {
  emailDelivery,
  EmailDeliveryStatus,
  EmailTemplate,
} from "../schemas/email";

export type EmailDeliveryRow = InferSelectModel<typeof emailDelivery>;

export interface EmailDeliveryDTO {
  id: string;
  store_id: string;
  order_id: string;
  template: EmailTemplate;
  recipient: string;
  status: EmailDeliveryStatus;
  attempts: number;
  next_attempt_at: string;
  last_attempt_at: string | null;
  sent_at: string | null;
  provider: string | null;
  provider_message_id: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Result of one delivery attempt, reported by the caller-supplied sender.
 *
 * `permanent` failures (missing order, opted-out recipient, unknown template)
 * move the row to `skipped` immediately; every other failure is retried with
 * exponential backoff up to `EMAIL_MAX_ATTEMPTS`.
 */
export type EmailDeliveryOutcome =
  | { ok: true; provider?: string; messageId?: string }
  | { ok: false; error: string; permanent?: boolean };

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
