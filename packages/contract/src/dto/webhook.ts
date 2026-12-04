export type WebhookDeliveryStatus = "pending" | "delivered" | "failed";

export interface WebhookEndpointDTO {
  id: string;
  url: string;
  description: string | null;
  events: string[];
  active: boolean;
  /** Last four secret characters; the full secret is returned once. */
  secretRedacted: string;
  /** Present only on create and secret rotation responses. */
  secret?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryDTO {
  id: string;
  endpointId: string;
  eventId: string;
  eventType: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  nextAttemptAt: string;
  lastAttemptAt: string | null;
  responseStatus: number | null;
  error: string | null;
  deliveredAt: string | null;
  createdAt: string;
}
