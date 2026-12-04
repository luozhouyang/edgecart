import type { MetadataValue } from "../common/metadata";
import type { Metadata } from "../common/metadata";

export interface CreateWebhookEndpointRequest {
  url?: MetadataValue;
  events?: MetadataValue;
  description?: MetadataValue;
  active?: MetadataValue;
}

export interface UpdateWebhookEndpointRequest {
  url?: MetadataValue;
  events?: MetadataValue;
  description?: MetadataValue;
  active?: MetadataValue;
}

export interface HealthResponse {
  status: "ok" | "error";
  database: "ok" | "error";
  timestamp: string;
}

export interface AuditLogDTO {
  id: string;
  store_id: string | null;
  actor_id: string | null;
  actor_type: string | null;
  method: string;
  path: string;
  resource: string | null;
  resource_id: string | null;
  status_code: number;
  request_id: string | null;
  ip: string | null;
  user_agent: string | null;
  metadata: Metadata;
  created_at: string;
}

export interface OutboxEventDTO {
  id: string;
  store_id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: Metadata;
  status: string;
  attempts: number;
  available_at: string;
  processed_at: string | null;
  error: string | null;
  metadata: Metadata;
  created_at: string;
  updated_at: string;
}
