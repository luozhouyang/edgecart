import type { InferSelectModel } from "drizzle-orm";
import type {
  webhookDelivery,
  webhookEndpoint,
} from "../schemas/webhook";
import type { WebhookDeliveryStatus } from "../schemas/webhook";

export type WebhookEndpointRow = InferSelectModel<typeof webhookEndpoint>;
export type WebhookDeliveryRow = InferSelectModel<typeof webhookDelivery>;

export interface WebhookEndpointDTO {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  active: boolean;
  /** Last four secret characters; the full secret is returned once. */
  secret_redacted: string;
  /** Present only on create and secret rotation responses. */
  secret?: string;
  created_at: string;
  updated_at: string;
}

export interface WebhookDeliveryDTO {
  id: string;
  endpoint_id: string;
  event_id: string;
  event_type: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  next_attempt_at: string;
  last_attempt_at: string | null;
  response_status: number | null;
  error: string | null;
  delivered_at: string | null;
  created_at: string;
}

export function redactWebhookSecret(secret: string): string {
  return `whsec_...${secret.slice(-4)}`;
}

export function toWebhookEndpointDTO(
  row: WebhookEndpointRow,
  options: { includeSecret?: boolean } = {}
): WebhookEndpointDTO {
  return {
    id: row.id,
    url: row.url,
    description: row.description ?? null,
    events: row.events,
    active: row.active,
    secret_redacted: redactWebhookSecret(row.secret),
    ...(options.includeSecret ? { secret: row.secret } : {}),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toWebhookDeliveryDTO(
  row: WebhookDeliveryRow
): WebhookDeliveryDTO {
  return {
    id: row.id,
    endpoint_id: row.endpointId,
    event_id: row.eventId,
    event_type: row.eventType,
    status: row.status,
    attempts: row.attempts,
    next_attempt_at: row.nextAttemptAt.toISOString(),
    last_attempt_at: row.lastAttemptAt
      ? row.lastAttemptAt.toISOString()
      : null,
    response_status: row.responseStatus ?? null,
    error: row.error ?? null,
    delivered_at: row.deliveredAt
      ? row.deliveredAt.toISOString()
      : null,
    created_at: row.createdAt.toISOString(),
  };
}
