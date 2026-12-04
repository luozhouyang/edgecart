import type { AdminObservabilityResource, HealthResponse, OutboxEventDTO, AuditLogListResponse } from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { withQuery } from "./_query";

export function createObservabilityResource(
  request: AdminRequest
): AdminObservabilityResource {
  return {
    async health() {
      return await request<HealthResponse>("/health");
    },

    auditLogs: {
      async list(query) {
        return await request<AuditLogListResponse>(
          withQuery("/audit-logs", {
            resource: query?.resource,
            actor_id: query?.actor_id,
            limit: query?.limit,
            offset: query?.offset,
            order: query?.order,
          })
        );
      },
    },

    outboxEvents: {
      async list(query) {
        const body = await request<{ outbox_events: OutboxEventDTO[] }>(
          withQuery("/outbox-events", {
            status: query?.status,
            limit: query?.limit,
          })
        );
        return body.outbox_events;
      },

      async drain(query) {
        return await request<{ drained: number; events: OutboxEventDTO[] }>(
          withQuery("/outbox-events/drain", { limit: query?.limit }),
          { method: "POST" }
        );
      },
    },
  };
}
