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
  storeId: string | null;
  actorId: string | null;
  actorType: string | null;
  method: string;
  path: string;
  resource: string | null;
  resourceId: string | null;
  statusCode: number;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
  metadata: Metadata;
  createdAt: string;
}

export interface OutboxEventDTO {
  id: string;
  storeId: string;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: Metadata;
  status: string;
  attempts: number;
  availableAt: string;
  processedAt: string | null;
  error: string | null;
  metadata: Metadata;
  createdAt: string;
  updatedAt: string;
}
