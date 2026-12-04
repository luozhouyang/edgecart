export type EmailTemplate = "order_confirmation";

export type EmailDeliveryStatus = "pending" | "sent" | "failed" | "skipped";

export interface EmailDeliveryDTO {
  id: string;
  storeId: string;
  orderId: string;
  template: EmailTemplate;
  recipient: string;
  status: EmailDeliveryStatus;
  attempts: number;
  nextAttemptAt: string;
  lastAttemptAt: string | null;
  sentAt: string | null;
  provider: string | null;
  providerMessageId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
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
