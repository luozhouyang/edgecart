import {
  CommerceError,
  errorMatchesConstraint,
  outboxEvent,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import { sql } from "drizzle-orm";

export const UPDATE_CAS_SENTINEL = "NOT NULL constraint failed: outbox_event.id";

/** Strictly monotonic updated_at token for optimistic concurrency. */
export function nextUpdatedAt(observed: string | Date): Date {
  const previous = new Date(observed).getTime();
  const now = Date.now();
  return new Date(now > previous ? now : previous + 1);
}

export function assertUpdatedAtFresh(
  observed: string | undefined,
  current: string,
  message: string
): void {
  if (observed === undefined) return;
  if (new Date(observed).getTime() !== new Date(current).getTime()) {
    throw new CommerceError("conflict", message);
  }
}

/**
 * Aborts the enclosing D1 batch with a NOT NULL constraint error when the
 * immediately preceding guarded UPDATE matched zero rows. Must stay directly
 * after the CAS update.
 */
export function abortIfPreviousUpdateMissed(db: CommerceDatabase) {
  return db.insert(outboxEvent).select(
    db
      .select({
        id: sql`NULL`.as("id"),
        storeId: sql`NULL`.as("storeId"),
        eventType: sql`NULL`.as("eventType"),
        aggregateType: sql`NULL`.as("aggregateType"),
        aggregateId: sql`NULL`.as("aggregateId"),
        payload: sql`NULL`.as("payload"),
        status: sql`'pending'`.as("status"),
        attempts: sql`0`.as("attempts"),
        availableAt: sql`0`.as("availableAt"),
        processedAt: sql`NULL`.as("processedAt"),
        error: sql`NULL`.as("error"),
        metadata: sql`NULL`.as("metadata"),
        createdAt: sql`0`.as("createdAt"),
        updatedAt: sql`0`.as("updatedAt"),
      })
      .from(sql`(select 1)`)
      .where(sql`changes() = 0`)
  );
}

export function rethrowUpdateCasError(error: unknown, message: string): never {
  if (errorMatchesConstraint(error, UPDATE_CAS_SENTINEL)) {
    throw new CommerceError("conflict", message);
  }
  throw error;
}
