import type { InferSelectModel } from "drizzle-orm";
import type { AuditLogDTO, OutboxEventDTO } from "@edgecart/contract";
import type { auditLog, outboxEvent } from "../schemas/observability";

export type AuditLogRow = InferSelectModel<typeof auditLog>;
export type OutboxEventRow = InferSelectModel<typeof outboxEvent>;

export function toAuditLogDTO(row: AuditLogRow): AuditLogDTO {
  return {
    id: row.id,
    store_id: row.storeId ?? null,
    actor_id: row.actorId ?? null,
    actor_type: row.actorType ?? null,
    method: row.method,
    path: row.path,
    resource: row.resource ?? null,
    resource_id: row.resourceId ?? null,
    status_code: row.statusCode,
    request_id: row.requestId ?? null,
    ip: row.ip ?? null,
    user_agent: row.userAgent ?? null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
  };
}

export function toOutboxEventDTO(row: OutboxEventRow): OutboxEventDTO {
  return {
    id: row.id,
    store_id: row.storeId,
    event_type: row.eventType,
    aggregate_type: row.aggregateType,
    aggregate_id: row.aggregateId,
    payload: row.payload,
    status: row.status,
    attempts: row.attempts,
    available_at: row.availableAt.toISOString(),
    processed_at: row.processedAt ? row.processedAt.toISOString() : null,
    error: row.error ?? null,
    metadata: row.metadata ?? {},
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}
