export type WebhookDeliveryStatus = "pending" | "delivered" | "failed";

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
