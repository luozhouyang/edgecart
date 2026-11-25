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
  type OutboxEventRow,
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

/** How long a claimed event stays invisible to other drainers. */
export const OUTBOX_LEASE_MS = 60_000;
/** Failed deliveries are retried until this many attempts, then marked failed. */
export const OUTBOX_MAX_ATTEMPTS = 5;
/** First retry delay; doubles on every failed attempt. */
const OUTBOX_BACKOFF_MS = 30_000;

export interface DrainOutboxOptions {
  /**
   * Publishes one event (queue producer, webhook, ...). Defaults to a no-op.
   * When it throws, the row is retried with exponential backoff.
   */
  deliver?: (event: OutboxEventDTO) => Promise<void>;
}

/**
 * Drizzle's D1 driver returns the raw `D1Result`; SQLite-backed test drivers
 * expose `changes` directly. Treat anything unrecognized as "not applied" so
 * an unclaimed row is never delivered.
 */
function appliedRowCount(result: unknown): number {
  if (typeof result !== "object" || result === null) {
    return 0;
  }

  const meta = (result as { meta?: { changes?: unknown } }).meta;
  if (typeof meta?.changes === "number") {
    return meta.changes;
  }

  const changes = (result as { changes?: unknown }).changes;
  return typeof changes === "number" ? changes : 0;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message.slice(0, 1000);
  }
  return String(error).slice(0, 1000);
}

/**
 * Claim a single pending event for this drainer with an optimistic CAS:
 * bump `available_at` into the future only while the row is still pending,
 * has the same attempt count and is currently available. D1 serializes
 * writes, so exactly one concurrent drainer sees `changes === 1`.
 */
async function claimOutboxEvent(
  db: CommerceDatabase,
  storeId: string,
  row: OutboxEventRow,
  now: Date,
  leaseUntil: Date
): Promise<boolean> {
  const result = await db
    .update(outboxEvent)
    .set({ availableAt: leaseUntil })
    .where(
      and(
        eq(outboxEvent.id, row.id),
        eq(outboxEvent.storeId, storeId),
        eq(outboxEvent.status, "pending"),
        eq(outboxEvent.attempts, row.attempts),
        lte(outboxEvent.availableAt, now)
      )
    )
    .run();

  return appliedRowCount(result) === 1;
}

async function recordOutboxFailure(
  db: CommerceDatabase,
  storeId: string,
  row: OutboxEventRow,
  error: unknown
): Promise<void> {
  const attempts = row.attempts + 1;
  const exhausted = attempts >= OUTBOX_MAX_ATTEMPTS;
  const backoffMs = OUTBOX_BACKOFF_MS * 2 ** Math.max(attempts - 1, 0);

  try {
    await db
      .update(outboxEvent)
      .set({
        status: exhausted ? "failed" : "pending",
        attempts,
        error: errorMessage(error),
        availableAt: new Date(Date.now() + backoffMs),
      })
      .where(
        and(
          eq(outboxEvent.id, row.id),
          eq(outboxEvent.storeId, storeId),
          eq(outboxEvent.status, "pending"),
          eq(outboxEvent.attempts, row.attempts)
        )
      );
  } catch (updateError) {
    // The lease expires on its own, so the event becomes deliverable again.
    console.error(
      `Failed to record outbox delivery failure for ${row.id}`,
      updateError
    );
  }
}

/**
 * Drains pending events for one store. Each row is claimed through a
 * conditional UPDATE before delivery, so concurrent drains never deliver the
 * same row twice. A row is only marked `processed` after `deliver` (when
 * provided) succeeds; failed deliveries keep the row pending with a
 * backoff (or mark it `failed` after `OUTBOX_MAX_ATTEMPTS`).
 *
 * Delivery is at-least-once: if a worker dies after delivery but before the
 * `processed` update, the lease expires and the event is delivered again.
 */
export async function drainOutboxEventsForStore(
  db: CommerceDatabase,
  storeId: string,
  limit = 20,
  options: DrainOutboxOptions = {}
): Promise<{ drained: number; events: OutboxEventDTO[] }> {
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + OUTBOX_LEASE_MS);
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

  const drained: OutboxEventDTO[] = [];

  for (const row of rows) {
    if (!(await claimOutboxEvent(db, storeId, row, now, leaseUntil))) {
      // Another drainer won the claim or the row changed underneath us.
      continue;
    }

    const event = toOutboxEventDTO(row);

    try {
      if (options.deliver) {
        await options.deliver(event);
      }
    } catch (error) {
      console.error(`Outbox delivery failed for ${row.id}`, error);
      await recordOutboxFailure(db, storeId, row, error);
      continue;
    }

    const processedAt = new Date();
    const attempts = row.attempts + 1;

    try {
      const result = await db
        .update(outboxEvent)
        .set({
          status: "processed",
          processedAt,
          attempts,
          error: null,
        })
        .where(
          and(
            eq(outboxEvent.id, row.id),
            eq(outboxEvent.storeId, storeId),
            eq(outboxEvent.status, "pending"),
            eq(outboxEvent.attempts, row.attempts)
          )
        );

      if (appliedRowCount(result) !== 1) {
        console.error(
          `Outbox event ${row.id} changed before it was marked processed`
        );
        continue;
      }
    } catch (error) {
      // Leave the row claimed (the lease expires) so it is retried.
      console.error(
        `Failed to mark outbox event ${row.id} processed`,
        error
      );
      continue;
    }

    drained.push(
      toOutboxEventDTO({
        ...row,
        status: "processed",
        processedAt,
        attempts,
        updatedAt: processedAt,
      })
    );
  }

  return { drained: drained.length, events: drained };
}

