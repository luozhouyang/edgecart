import type { AuditLogDTO, HealthResponse, OutboxEventDTO } from "../dto/observability";
import type { ListResponse } from "../common/pagination";

export interface AuditLogListQuery {
  resource?: string;
  actor_id?: string;
  limit?: number;
  offset?: number;
  order?: string;
}

export interface OutboxEventListQuery {
  status?: string;
  limit?: number;
}

export interface AdminOutboxEventsResource {
  list(query?: OutboxEventListQuery): Promise<OutboxEventDTO[]>;
  drain(query?: { limit?: number }): Promise<{
    drained: number;
    events: OutboxEventDTO[];
  }>;
}

export interface AdminObservabilityResource {
  health(): Promise<HealthResponse>;
  auditLogs: {
    list(
      query?: AuditLogListQuery
    ): Promise<ListResponse<"audit_logs", AuditLogDTO>>;
  };
  outboxEvents: AdminOutboxEventsResource;
}
