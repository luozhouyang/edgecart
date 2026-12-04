export type EmailTemplate = "order_confirmation";

export type EmailDeliveryStatus = "pending" | "sent" | "failed" | "skipped";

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
