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
    secretRedacted: redactWebhookSecret(row.secret),
    ...(options.includeSecret ? { secret: row.secret } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toWebhookDeliveryDTO(
  row: WebhookDeliveryRow
): WebhookDeliveryDTO {
  return {
    id: row.id,
    endpointId: row.endpointId,
    eventId: row.eventId,
    eventType: row.eventType,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt.toISOString(),
    lastAttemptAt: row.lastAttemptAt
      ? row.lastAttemptAt.toISOString()
      : null,
    responseStatus: row.responseStatus ?? null,
    error: row.error ?? null,
    deliveredAt: row.deliveredAt
      ? row.deliveredAt.toISOString()
      : null,
    createdAt: row.createdAt.toISOString(),
  };
}
