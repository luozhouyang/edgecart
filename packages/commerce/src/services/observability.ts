import { and, asc, count, desc, eq, lte } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { ID_PREFIX, newId } from "../common/id";
import type { ListParams } from "../common/pagination";
import type { CommerceDatabase } from "../db";
import {
  toAuditLogDTO,
  toOutboxEventDTO,
  type AuditLogDTO,
  type OutboxEventDTO,
} from "../dto/observability";
import { auditLog, outboxEvent } from "../schema/observability";

export interface AuditLogListResult {
  auditLogs: AuditLogDTO[];
  count: number;
}

export async function recordAuditLog(
  db: CommerceDatabase,
  input: {
    storeId?: string | null;
    actorId?: string | null;
    actorType?: string | null;
    method: string;
    path: string;
    resource?: string | null;
    resourceId?: string | null;
    statusCode: number;
    requestId?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  await db.insert(auditLog).values({
    id: newId(ID_PREFIX.auditLog),
    storeId: input.storeId ?? null,
    actorId: input.actorId ?? null,
    actorType: input.actorType ?? null,
    method: input.method,
    path: input.path,
    resource: input.resource ?? null,
    resourceId: input.resourceId ?? null,
    statusCode: input.statusCode,
    requestId: input.requestId ?? null,
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
    metadata: input.metadata ?? null,
  });
}

export async function listAuditLogsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { resource?: string; actorId?: string } = {}
): Promise<AuditLogListResult> {
  const conditions: SQL[] = [eq(auditLog.storeId, storeId)];
  if (filters.resource) {
    conditions.push(eq(auditLog.resource, filters.resource));
  }
  if (filters.actorId) {
    conditions.push(eq(auditLog.actorId, filters.actorId));
  }

  const where = and(...conditions);
  const [{ value }] = await db
    .select({ value: count() })
    .from(auditLog)
    .where(where);

  const rows = await db
    .select()
    .from(auditLog)
    .where(where)
    .orderBy(desc(auditLog.createdAt))
    .limit(params.limit)
    .offset(params.offset);

  return { auditLogs: rows.map(toAuditLogDTO), count: Number(value) };
}

export function buildOutboxEventStatement(
  db: CommerceDatabase,
  input: {
    storeId: string;
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    payload?: Record<string, unknown>;
    availableAt?: Date;
  }
) {
  return db.insert(outboxEvent).values({
    id: newId(ID_PREFIX.outboxEvent),
    storeId: input.storeId,
    eventType: input.eventType,
    aggregateType: input.aggregateType,
    aggregateId: input.aggregateId,
    payload: input.payload ?? {},
    availableAt: input.availableAt ?? new Date(),
  });
}

export async function listOutboxEventsForStore(
  db: CommerceDatabase,
  storeId: string,
  options: { status?: string; limit?: number } = {}
): Promise<OutboxEventDTO[]> {
  const conditions: SQL[] = [eq(outboxEvent.storeId, storeId)];
  if (options.status) {
    conditions.push(
      eq(outboxEvent.status, options.status as never)
    );
  }

  const rows = await db
    .select()
    .from(outboxEvent)
    .where(and(...conditions))
    .orderBy(asc(outboxEvent.createdAt))
    .limit(Math.min(Math.max(options.limit ?? 50, 1), 200));

  return rows.map(toOutboxEventDTO);
}

/**
 * Marks pending events as processed. Delivery to an external queue/publisher
 * is intentionally out of scope; callers can swap this for a Queue producer.
 */
export async function drainOutboxEventsForStore(
  db: CommerceDatabase,
  storeId: string,
  limit = 20
): Promise<{ drained: number; events: OutboxEventDTO[] }> {
  const now = new Date();
  const rows = await db
    .select()
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.storeId, storeId),
        eq(outboxEvent.status, "pending"),
        lte(outboxEvent.availableAt, now)
      )
    )
    .orderBy(asc(outboxEvent.createdAt))
    .limit(Math.min(Math.max(limit, 1), 100));

  if (rows.length > 0) {
    await db.batch(
      rows.map((row) =>
        db
          .update(outboxEvent)
          .set({
            status: "processed",
            processedAt: now,
            attempts: row.attempts + 1,
          })
          .where(eq(outboxEvent.id, row.id))
      ) as never
    );
  }

  return {
    drained: rows.length,
    events: rows.map((row) =>
      toOutboxEventDTO({
        ...row,
        status: "processed",
        processedAt: now,
        attempts: row.attempts + 1,
        updatedAt: now,
      })
    ),
  };
}
