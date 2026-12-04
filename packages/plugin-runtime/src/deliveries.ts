import {
  and,
  asc,
  eq,
  inArray,
  lt,
  lte,
} from "drizzle-orm";
import { appliedRowCount, ID_PREFIX, newId, pluginDelivery, type CommerceDatabase, type PluginDeliveryRow } from "@edgecart/commerce-core";
import type { OutboxEventDTO, PluginEventData } from "@edgecart/contract";
import type { PluginHook } from "@edgecart/plugin-sdk";
import { getActivePluginInstallationsForHook } from "./installations";

export const PLUGIN_DELIVERY_BATCH = 20;
export const PLUGIN_DELIVERY_MAX_ATTEMPTS = 5;
export const PLUGIN_DELIVERY_BACKOFF_MS = 30_000;
export const PLUGIN_DELIVERY_RETENTION_DAYS = 30;
export const PLUGIN_DELIVERY_PURGE_MAX_ROWS = 500;
const PLUGIN_DELIVERY_PURGE_BATCH_SIZE = 100;
const PLUGIN_DELIVERY_MAX_BACKOFF_MS = 60 * 60_000;
const PLUGIN_DELIVERY_TRANSPORT_BACKOFF_MS = 5 * 60_000;

/**
 * A kernel/service failure is infrastructure, not a plugin failure: retrying
 * must not consume the plugin's five attempts or a platform outage would
 * permanently fail every queued action.
 */
export class PluginDeliveryTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginDeliveryTransportError";
  }
}

/**
 * Outbox event types with an asynchronous action-hook equivalent. Action
 * hooks are at-least-once: the plugin sees an event again if delivery could
 * not be confirmed before the lease expired.
 */
export const PLUGIN_ACTION_HOOK_FOR_EVENT: Record<string, PluginHook> = {
  "order.created": "order:created",
  "payment.captured": "order:paid",
  "fulfillment.shipped": "order:fulfilled",
  "order.canceled": "order:cancelled",
  "payment.refunded": "refund:created",
};

export interface PluginDeliveryInvocation {
  deliveryId: string;
  storeId: string;
  installId: string;
  hook: PluginHook;
  eventId: string;
  eventType: string;
  payload: PluginEventData;
}

export interface PluginDeliveryOutcome {
  ok: boolean;
  /** A permanent failure is skipped instead of retried. */
  permanent?: boolean;
  error?: string;
}

export type PluginDeliveryInvoker = (
  invocation: PluginDeliveryInvocation
) => Promise<PluginDeliveryOutcome>;

/**
 * Turns one outbox event into per-installation delivery rows. The unique
 * `(installation_id, event_id)` index makes repeated fan-out a no-op, which
 * is what queue redelivery and overlapping cron ticks need.
 */
export async function fanOutPluginDeliveriesForEvent(
  db: CommerceDatabase,
  event: OutboxEventDTO
): Promise<number> {
  if (!event?.store_id || !event.event_type) {
    return 0;
  }
  const hook = PLUGIN_ACTION_HOOK_FOR_EVENT[event.event_type];
  if (!hook) {
    return 0;
  }

  const installations = await getActivePluginInstallationsForHook(
    db,
    event.store_id,
    hook
  );
  if (installations.length === 0) {
    return 0;
  }

  const now = new Date();
  const eventData: PluginEventData = {
    id: event.id,
    store_id: event.store_id,
    event_type: event.event_type,
    aggregate_type: event.aggregate_type,
    aggregate_id: event.aggregate_id,
    payload: event.payload,
    status: event.status,
    attempts: event.attempts,
    available_at: event.available_at,
    processed_at: event.processed_at,
    error: event.error,
    metadata: event.metadata,
    created_at: event.created_at,
    updated_at: event.updated_at,
  };
  let created = 0;
  for (const { installation } of installations) {
    const result = await db
      .insert(pluginDelivery)
      .values({
        id: newId(ID_PREFIX.pluginDelivery),
        storeId: event.store_id,
        installationId: installation.id,
        eventId: event.id,
        eventType: event.event_type,
        event: eventData,
        status: "pending",
        attempts: 0,
        nextAttemptAt: now,
      })
      .onConflictDoNothing()
      .run();
    created += appliedRowCount(result);
  }
  return created;
}

export interface DeliverPluginDeliveriesOptions {
  limit?: number;
  now?: Date;
  invoke: PluginDeliveryInvoker;
}

export interface DeliverPluginDeliveriesResult {
  attempted: number;
  delivered: number;
  failed: number;
  skipped: number;
}

/**
 * Delivers due action hooks with a per-row lease and exponential backoff.
 * A crash after the plugin handled the event but before the row is marked
 * delivered re-invokes the hook, so plugins must be idempotent by event id.
 */
export async function deliverPendingPluginDeliveries(
  db: CommerceDatabase,
  options: DeliverPluginDeliveriesOptions
): Promise<DeliverPluginDeliveriesResult> {
  const now = options.now ?? new Date();
  const limit = Math.min(
    Math.max(options.limit ?? PLUGIN_DELIVERY_BATCH, 1),
    PLUGIN_DELIVERY_BATCH
  );
  const rows = await db
    .select()
    .from(pluginDelivery)
    .where(
      and(
        eq(pluginDelivery.status, "pending"),
        lte(pluginDelivery.nextAttemptAt, now)
      )
    )
    .orderBy(asc(pluginDelivery.nextAttemptAt))
    .limit(limit);

  if (rows.length === 0) {
    return { attempted: 0, delivered: 0, failed: 0, skipped: 0 };
  }

  const leaseUntil = new Date(now.getTime() + 60_000);
  let delivered = 0;
  let failed = 0;
  let skipped = 0;

  const processRow = async (row: PluginDeliveryRow): Promise<void> => {
    if (!(await claimDelivery(db, row, now, leaseUntil))) {
      return;
    }

    const hook = PLUGIN_ACTION_HOOK_FOR_EVENT[row.eventType];
    if (!hook) {
      await markSkipped(db, row, now, "No action hook for event type");
      skipped += 1;
      return;
    }

    const event: Partial<OutboxEventDTO> = row.event;
    const payload = event.payload ?? row.event;

    try {
      const outcome = await options.invoke({
        deliveryId: row.id,
        storeId: row.storeId,
        installId: row.installationId,
        hook,
        eventId: row.eventId,
        eventType: row.eventType,
        payload,
      });
      if (outcome.ok) {
        await markDelivered(db, row, now);
        delivered += 1;
      } else if (outcome.permanent) {
        await markSkipped(
          db,
          row,
          now,
          outcome.error ?? "Plugin installation is not active"
        );
        skipped += 1;
      } else {
        await markDeliveryFailure(
          db,
          row,
          now,
          outcome.error ?? "Plugin invocation failed"
        );
        failed += 1;
      }
    } catch (error) {
      if (error instanceof PluginDeliveryTransportError) {
        await markTransportRetry(
          db,
          row,
          now,
          error instanceof Error ? error.message : String(error)
        );
      } else {
        await markDeliveryFailure(
          db,
          row,
          now,
          error instanceof Error ? error.message : String(error)
        );
        failed += 1;
      }
    }
  };

  // Bounded concurrency keeps a burst within the Worker's subrequest/CPU
  // budget while avoiding one-at-a-time delivery.
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(4, rows.length) },
    async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= rows.length) return;
        await processRow(rows[index]);
      }
    }
  );
  await Promise.all(workers);

  return {
    attempted: rows.length,
    delivered,
    failed,
    skipped,
  };
}

export interface PurgePluginDeliveriesOptions {
  olderThanDays?: number;
  limit?: number;
  nowMs?: number;
}

export interface PurgePluginDeliveriesResult {
  deleted: number;
  batches: number;
  older_than_days: number;
}

/** Removes settled delivery rows; pending work is never purged. */
export async function purgePluginDeliveries(
  db: CommerceDatabase,
  options: PurgePluginDeliveriesOptions = {}
): Promise<PurgePluginDeliveriesResult> {
  const olderThanDays = Math.max(
    options.olderThanDays ?? PLUGIN_DELIVERY_RETENTION_DAYS,
    1
  );
  const maxRows = Math.min(
    Math.max(options.limit ?? PLUGIN_DELIVERY_PURGE_MAX_ROWS, 1),
    PLUGIN_DELIVERY_PURGE_MAX_ROWS
  );
  const nowMs = options.nowMs ?? Date.now();
  const cutoff = new Date(
    nowMs - olderThanDays * 24 * 60 * 60 * 1000
  );

  let deleted = 0;
  let batches = 0;

  while (deleted < maxRows) {
    const batchLimit = Math.min(
      PLUGIN_DELIVERY_PURGE_BATCH_SIZE,
      maxRows - deleted
    );
    const rows = await db
      .select({ id: pluginDelivery.id })
      .from(pluginDelivery)
      .where(
        and(
          inArray(pluginDelivery.status, ["delivered", "failed", "skipped"]),
          lt(pluginDelivery.createdAt, cutoff)
        )
      )
      .orderBy(asc(pluginDelivery.createdAt))
      .limit(batchLimit);

    if (rows.length === 0) {
      break;
    }

    const result = await db
      .delete(pluginDelivery)
      .where(
        inArray(
          pluginDelivery.id,
          rows.map((row) => row.id)
        )
      )
      .run();
    const changes = appliedRowCount(result);
    batches += 1;
    deleted += changes;

    if (rows.length < batchLimit || changes === 0) {
      break;
    }
  }

  return { deleted, batches, older_than_days: olderThanDays };
}

async function claimDelivery(
  db: CommerceDatabase,
  row: PluginDeliveryRow,
  now: Date,
  leaseUntil: Date
): Promise<boolean> {
  const result = await db
    .update(pluginDelivery)
    .set({ nextAttemptAt: leaseUntil })
    .where(
      and(
        eq(pluginDelivery.id, row.id),
        eq(pluginDelivery.status, "pending"),
        eq(pluginDelivery.attempts, row.attempts),
        lte(pluginDelivery.nextAttemptAt, now)
      )
    )
    .run();
  return appliedRowCount(result) === 1;
}

async function markDelivered(
  db: CommerceDatabase,
  row: PluginDeliveryRow,
  now: Date
): Promise<void> {
  await db
    .update(pluginDelivery)
    .set({
      status: "delivered",
      attempts: row.attempts + 1,
      lastAttemptAt: now,
      deliveredAt: now,
      error: null,
    })
    .where(
      and(
        eq(pluginDelivery.id, row.id),
        eq(pluginDelivery.status, "pending"),
        eq(pluginDelivery.attempts, row.attempts)
      )
    );
}

async function markSkipped(
  db: CommerceDatabase,
  row: PluginDeliveryRow,
  now: Date,
  reason: string
): Promise<void> {
  await db
    .update(pluginDelivery)
    .set({
      status: "skipped",
      attempts: row.attempts + 1,
      lastAttemptAt: now,
      error: reason.slice(0, 1_000),
    })
    .where(
      and(
        eq(pluginDelivery.id, row.id),
        eq(pluginDelivery.status, "pending"),
        eq(pluginDelivery.attempts, row.attempts)
      )
    );
}

async function markDeliveryFailure(
  db: CommerceDatabase,
  row: PluginDeliveryRow,
  now: Date,
  error: string
): Promise<void> {  const attempts = row.attempts + 1;
  const exhausted = attempts >= PLUGIN_DELIVERY_MAX_ATTEMPTS;
  const backoffMs = Math.min(
    PLUGIN_DELIVERY_BACKOFF_MS * 2 ** Math.max(attempts - 1, 0),
    PLUGIN_DELIVERY_MAX_BACKOFF_MS
  );

  await db
    .update(pluginDelivery)
    .set({
      status: exhausted ? "failed" : "pending",
      attempts,
      nextAttemptAt: new Date(now.getTime() + backoffMs),
      lastAttemptAt: now,
      error: error.slice(0, 1_000),
    })
    .where(
      and(
        eq(pluginDelivery.id, row.id),
        eq(pluginDelivery.status, "pending"),
        eq(pluginDelivery.attempts, row.attempts)
      )
    );
}

/**
 * Schedules a retry without consuming an attempt. Used for kernel/service
 * outages so a platform incident never exhausts plugin delivery attempts.
 */
async function markTransportRetry(
  db: CommerceDatabase,
  row: PluginDeliveryRow,
  now: Date,
  error: string
): Promise<void> {
  await db
    .update(pluginDelivery)
    .set({
      nextAttemptAt: new Date(now.getTime() + PLUGIN_DELIVERY_TRANSPORT_BACKOFF_MS),
      lastAttemptAt: now,
      error: error.slice(0, 1_000),
    })
    .where(
      and(
        eq(pluginDelivery.id, row.id),
        eq(pluginDelivery.status, "pending"),
        eq(pluginDelivery.attempts, row.attempts)
      )
    );
}
