import type { InferSelectModel } from "drizzle-orm";
import type { AuditLogDTO, OutboxEventDTO } from "@edgecart/contract";
import type { auditLog, outboxEvent } from "../schemas/observability";

export type AuditLogRow = InferSelectModel<typeof auditLog>;
export type OutboxEventRow = InferSelectModel<typeof outboxEvent>;

export function toAuditLogDTO(row: AuditLogRow): AuditLogDTO {
  return {
    id: row.id,
    storeId: row.storeId ?? null,
    actorId: row.actorId ?? null,
    actorType: row.actorType ?? null,
    method: row.method,
    path: row.path,
    resource: row.resource ?? null,
    resourceId: row.resourceId ?? null,
    statusCode: row.statusCode,
    requestId: row.requestId ?? null,
    ip: row.ip ?? null,
    userAgent: row.userAgent ?? null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
  };
}

export function toOutboxEventDTO(row: OutboxEventRow): OutboxEventDTO {
  return {
    id: row.id,
    storeId: row.storeId,
    eventType: row.eventType,
    aggregateType: row.aggregateType,
    aggregateId: row.aggregateId,
    payload: row.payload,
    status: row.status,
    attempts: row.attempts,
    availableAt: row.availableAt.toISOString(),
    processedAt: row.processedAt ? row.processedAt.toISOString() : null,
    error: row.error ?? null,
    metadata: row.metadata ?? {},
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
