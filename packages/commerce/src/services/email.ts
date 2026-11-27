import { and, asc, eq, inArray, isNull, lt, lte } from "drizzle-orm";
import { appliedRowCount } from "../common/rows";
import { ID_PREFIX, newId } from "../common/id";
import type { CommerceDatabase } from "../db";
import {
  toEmailDeliveryDTO,
  type EmailDeliveryDTO,
  type EmailDeliveryOutcome,
  type EmailDeliveryRow,
} from "../dto/email";
import type { OutboxEventDTO } from "../dto/observability";
import { emailDelivery } from "../schema/email";
import type { EmailTemplate } from "../schema/email";
import { order } from "../schema/order";

export const EMAIL_MAX_ATTEMPTS = 5;
export const EMAIL_BACKOFF_MS = 30_000;
export const EMAIL_DELIVERY_BATCH = 20;
/** How long a claimed row stays leased out while the transport is sending. */
export const EMAIL_DELIVERY_LEASE_MS = 10_000;
export const EMAIL_DELIVERY_RETENTION_DAYS = 30;
export const EMAIL_DELIVERY_PURGE_MAX_ROWS = 500;
const EMAIL_DELIVERY_PURGE_BATCH_SIZE = 100;
const EMAIL_MAX_BACKOFF_MS = 60 * 60_000;

const ORDER_CONFIRMATION_TEMPLATE: EmailTemplate = "order_confirmation";

/**
 * Queues the order-confirmation email for an `order.created` outbox event.
 *
 * Fan-out happens after the checkout transaction commits (the event is
 * written in the same batch as the order), so a mail failure can never fail
 * checkout. The unique `(store_id, order_id, template)` index makes repeated
 * fan-out a no-op, which is required because outbox delivery is at-least-once.
 */
export async function fanOutEmailDeliveriesForEvent(
  db: CommerceDatabase,
  event: OutboxEventDTO
): Promise<number> {
  if (event.event_type !== "order.created") {
    return 0;
  }

  const orderId =
    typeof event.payload?.order_id === "string"
      ? event.payload.order_id
      : event.aggregate_type === "order"
        ? event.aggregate_id
        : null;
  if (!orderId) {
    return 0;
  }

  return enqueueOrderConfirmationEmail(db, event.store_id, orderId);
}

/**
 * Inserts one pending confirmation row per order. Orders without an email,
 * deleted orders, and orders that opted out of notifications are skipped.
 * Returns the number of rows inserted (0 or 1).
 */
export async function enqueueOrderConfirmationEmail(
  db: CommerceDatabase,
  storeId: string,
  orderId: string,
  options: { now?: Date } = {}
): Promise<number> {
  const [row] = await db
    .select({
      id: order.id,
      email: order.email,
      noNotification: order.noNotification,
    })
    .from(order)
    .where(
      and(
        eq(order.id, orderId),
        eq(order.storeId, storeId),
        isNull(order.deletedAt)
      )
    )
    .limit(1);

  if (!row?.email || row.noNotification === true) {
    return 0;
  }

  const now = options.now ?? new Date();
  const result = await db
    .insert(emailDelivery)
    .values({
      id: newId(ID_PREFIX.emailDelivery),
      storeId,
      orderId,
      template: ORDER_CONFIRMATION_TEMPLATE,
      recipient: row.email.toLowerCase(),
      status: "pending",
      attempts: 0,
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .run();

  return appliedRowCount(result);
}

export interface DeliverPendingEmailDeliveriesOptions {
  /**
   * Performs one delivery attempt. Composing the message (loading the order,
   * rendering templates, choosing a transport) lives outside this module; the
   * queue only owns claim/lease/backoff bookkeeping.
   */
  deliver: (delivery: EmailDeliveryDTO) => Promise<EmailDeliveryOutcome>;
  limit?: number;
  now?: Date;
}

export interface DeliverPendingEmailDeliveriesResult {
  attempted: number;
  sent: number;
  failed: number;
  skipped: number;
}

/**
 * Delivers due email rows with a per-row lease and exponential backoff.
 * Delivery is at-least-once: a crash after the provider accepts the message
 * but before the row is marked sent retries it.
 */
export async function deliverPendingEmailDeliveries(
  db: CommerceDatabase,
  options: DeliverPendingEmailDeliveriesOptions
): Promise<DeliverPendingEmailDeliveriesResult> {
  const now = options.now ?? new Date();
  const limit = Math.min(
    Math.max(options.limit ?? EMAIL_DELIVERY_BATCH, 1),
    EMAIL_DELIVERY_BATCH
  );

  const rows = await db
    .select()
    .from(emailDelivery)
    .where(
      and(
        eq(emailDelivery.status, "pending"),
        lte(emailDelivery.nextAttemptAt, now)
      )
    )
    .orderBy(asc(emailDelivery.nextAttemptAt), asc(emailDelivery.createdAt))
    .limit(limit);

  if (rows.length === 0) {
    return { attempted: 0, sent: 0, failed: 0, skipped: 0 };
  }

  const leaseUntil = new Date(now.getTime() + EMAIL_DELIVERY_LEASE_MS);
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const row of rows) {
    if (!(await claimEmailDelivery(db, row, now, leaseUntil))) {
      continue;
    }

    let outcome: EmailDeliveryOutcome;
    try {
      outcome = await options.deliver(toEmailDeliveryDTO(row));
    } catch (error) {
      outcome = {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }

    if (outcome.ok) {
      await markEmailSent(db, row, now, outcome);
      sent += 1;
    } else if (outcome.permanent) {
      await markEmailSkipped(db, row, now, outcome.error);
      skipped += 1;
    } else {
      await markEmailFailed(db, row, now, outcome.error);
      failed += 1;
    }
  }

  return { attempted: rows.length, sent, failed, skipped };
}

/** CAS claim: only one worker can hold the lease for `(id, attempts)`. */
async function claimEmailDelivery(
  db: CommerceDatabase,
  row: EmailDeliveryRow,
  now: Date,
  leaseUntil: Date
): Promise<boolean> {
  const result = await db
    .update(emailDelivery)
    .set({ nextAttemptAt: leaseUntil })
    .where(
      and(
        eq(emailDelivery.id, row.id),
        eq(emailDelivery.status, "pending"),
        eq(emailDelivery.attempts, row.attempts),
        lte(emailDelivery.nextAttemptAt, now)
      )
    )
    .run();

  return appliedRowCount(result) === 1;
}

async function markEmailSent(
  db: CommerceDatabase,
  row: EmailDeliveryRow,
  now: Date,
  outcome: Extract<EmailDeliveryOutcome, { ok: true }>
): Promise<void> {
  await db
    .update(emailDelivery)
    .set({
      status: "sent",
      attempts: row.attempts + 1,
      lastAttemptAt: now,
      sentAt: now,
      provider: outcome.provider ?? null,
      providerMessageId: outcome.messageId ?? null,
      error: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(emailDelivery.id, row.id),
        eq(emailDelivery.status, "pending"),
        eq(emailDelivery.attempts, row.attempts)
      )
    )
    .run();
}

async function markEmailFailed(
  db: CommerceDatabase,
  row: EmailDeliveryRow,
  now: Date,
  error: string
): Promise<void> {
  const attempts = row.attempts + 1;
  const exhausted = attempts >= EMAIL_MAX_ATTEMPTS;
  const backoffMs = Math.min(
    EMAIL_BACKOFF_MS * 2 ** Math.max(attempts - 1, 0),
    EMAIL_MAX_BACKOFF_MS
  );

  await db
    .update(emailDelivery)
    .set({
      status: exhausted ? "failed" : "pending",
      attempts,
      lastAttemptAt: now,
      nextAttemptAt: new Date(now.getTime() + backoffMs),
      error,
      updatedAt: now,
    })
    .where(
      and(
        eq(emailDelivery.id, row.id),
        eq(emailDelivery.status, "pending"),
        eq(emailDelivery.attempts, row.attempts)
      )
    )
    .run();
}

/** Terminal no-send: retrying cannot help (no recipient, opted out, ...). */
async function markEmailSkipped(
  db: CommerceDatabase,
  row: EmailDeliveryRow,
  now: Date,
  error: string
): Promise<void> {
  await db
    .update(emailDelivery)
    .set({
      status: "skipped",
      attempts: row.attempts + 1,
      lastAttemptAt: now,
      error,
      updatedAt: now,
    })
    .where(
      and(
        eq(emailDelivery.id, row.id),
        eq(emailDelivery.status, "pending"),
        eq(emailDelivery.attempts, row.attempts)
      )
    )
    .run();
}

export interface PurgeEmailDeliveriesResult {
  deleted: number;
  batches: number;
  older_than_days: number;
}

/**
 * Deletes terminal email rows older than the retention window. Pending rows
 * are never purged, so a temporarily unavailable transport cannot drop mail.
 */
export async function purgeEmailDeliveries(
  db: CommerceDatabase,
  options: { olderThanDays?: number; limit?: number; now?: Date } = {}
): Promise<PurgeEmailDeliveriesResult> {
  const olderThanDays =
    options.olderThanDays ?? EMAIL_DELIVERY_RETENTION_DAYS;
  const maxRows = Math.min(
    Math.max(options.limit ?? EMAIL_DELIVERY_PURGE_MAX_ROWS, 0),
    EMAIL_DELIVERY_PURGE_MAX_ROWS
  );
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - olderThanDays * 24 * 60 * 60 * 1000);

  let deleted = 0;
  let batches = 0;

  while (deleted < maxRows) {
    const batchLimit = Math.min(
      EMAIL_DELIVERY_PURGE_BATCH_SIZE,
      maxRows - deleted
    );
    const rows = await db
      .select({ id: emailDelivery.id })
      .from(emailDelivery)
      .where(
        and(
          // `pending` rows are retried; only terminal rows are purged.
          inArray(emailDelivery.status, ["sent", "failed", "skipped"]),
          lt(emailDelivery.createdAt, cutoff)
        )
      )
      .orderBy(asc(emailDelivery.createdAt))
      .limit(batchLimit);

    if (rows.length === 0) {
      break;
    }

    const result = await db
      .delete(emailDelivery)
      .where(
        inArray(
          emailDelivery.id,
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
