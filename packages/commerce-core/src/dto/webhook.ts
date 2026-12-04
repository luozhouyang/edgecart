import type { InferSelectModel } from "drizzle-orm";
import type {
  WebhookDeliveryDTO,
  WebhookEndpointDTO,
} from "@edgecart/contract";
import type {
  webhookDelivery,
  webhookEndpoint,
} from "../schemas/webhook";

export type WebhookEndpointRow = InferSelectModel<typeof webhookEndpoint>;
export type WebhookDeliveryRow = InferSelectModel<typeof webhookDelivery>;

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
