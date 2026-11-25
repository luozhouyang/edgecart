/// <reference types="@cloudflare/workers-types" />

import {
  deliverPendingWebhookDeliveries,
  drainAllPendingOutbox,
  fanOutWebhookDeliveriesForEvent,
  OUTBOX_PURGE_MAX_ROWS,
  OUTBOX_RETENTION_DAYS,
  purgeOutboxEvents,
  purgeWebhookDeliveries,
  WEBHOOK_DELIVERY_BATCH,
  WEBHOOK_DELIVERY_PURGE_MAX_ROWS,
  WEBHOOK_DELIVERY_RETENTION_DAYS,
  type CommerceDatabase,
  type OutboxEventDTO,
} from "@edgecart/commerce";
import { drizzle } from "drizzle-orm/d1";

/**
 * Transactional-outbox delivery worker.
 *
 * The cron trigger drains pending `outbox_event` rows and publishes each one
 * to the `edgecart-outbox` queue. The row is marked `processed` as soon as
 * the queue accepts the message, not when a downstream consumer handles it.
 *
 * Queues are at-least-once: a consumer can see the same event again after a
 * retry, a lease expiry, or a worker crash between publish and the
 * `processed` update. Every downstream handler must therefore be idempotent
 * by the event `id` (for example with a processed-event table or an
 * idempotency key on the external API call). This worker only logs; it uses
 * the event id as the stable identifier, so replayed deliveries produce
 * duplicate log lines but no duplicate side effects.
 */

interface OutboxProducer {
  send(body: unknown, options?: { contentType?: "json" }): Promise<unknown>;
}

export interface OutboxWorkerEnv {
  DB: D1Database;
  OUTBOX_QUEUE: OutboxProducer;
}

type ValidatedOutboxMessage = OutboxEventDTO;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Validates the minimum routing fields of a queue message. Everything else in
 * the payload is deliberately optional so older consumers tolerate new
 * fields, and unknown event types are accepted (and acked) for forward
 * compatibility: a producer rolling out a new event type must not poison the
 * queue for existing consumers.
 */
function validateOutboxMessage(body: unknown): ValidatedOutboxMessage | null {
  if (!isRecord(body)) {
    return null;
  }

  const id = nonEmptyString(body.id);
  const eventType = nonEmptyString(body.event_type);
  const storeId = nonEmptyString(body.store_id);
  if (!id || !eventType || !storeId) {
    return null;
  }

  const createdAt =
    nonEmptyString(body.created_at) ?? new Date().toISOString();

  return {
    id,
    event_type: eventType,
    store_id: storeId,
    aggregate_type: nonEmptyString(body.aggregate_type) ?? "",
    aggregate_id: nonEmptyString(body.aggregate_id) ?? "",
    payload: isRecord(body.payload) ? body.payload : {},
    status: nonEmptyString(body.status) ?? "processed",
    attempts: typeof body.attempts === "number" ? body.attempts : 0,
    available_at: nonEmptyString(body.available_at) ?? createdAt,
    processed_at: nonEmptyString(body.processed_at),
    error: nonEmptyString(body.error),
    metadata: isRecord(body.metadata) ? body.metadata : {},
    created_at: createdAt,
    updated_at: nonEmptyString(body.updated_at) ?? createdAt,
  };
}

export default {
  /**
   * Runs every minute. Batches are intentionally small: at most 20 stores and
   * 10 events per store, so one tick stays well inside D1 and subrequest
   * limits. The store slice rotates every minute so busy stores cannot starve
   * the rest, and any remaining events are picked up by the next tick.
   *
   * After draining, old processed/failed rows are purged best-effort. A purge
   * failure is logged and never fails the tick, so delivery is unaffected.
   */
  async scheduled(
    _controller: ScheduledController,
    env: OutboxWorkerEnv,
    _ctx: ExecutionContext
  ): Promise<void> {
    const db = drizzle(env.DB) as unknown as CommerceDatabase;
    let webhookDeliveries = 0;

    const result = await drainAllPendingOutbox(db, {
      storeLimit: 20,
      perStoreLimit: 10,
      deliver: async (event: OutboxEventDTO): Promise<void> => {
        // Fan out webhook rows before the outbox marks the event processed:
        // a D1 failure here keeps the event pending so the next tick retries
        // it. The unique (endpoint_id, event_id) index makes this idempotent
        // when the queue redelivers the same event.
        webhookDeliveries += await fanOutWebhookDeliveriesForEvent(
          db,
          event
        );
        // A successful send marks the row processed; a failed send is retried
        // by the outbox with exponential backoff.
        await env.OUTBOX_QUEUE.send(event);
      },
    });

    const failedStoreIds = [
      ...new Set(result.failures.map((failure) => failure.store_id)),
    ];

    console.log(
      JSON.stringify({
        event: "outbox.drain",
        stores: result.stores,
        drained: result.drained,
        webhook_deliveries: webhookDeliveries,
        error_count: result.errorCount,
        failed_store_ids: failedStoreIds,
      })
    );

    try {
      const deliveries = await deliverPendingWebhookDeliveries(db, {
        limit: WEBHOOK_DELIVERY_BATCH,
      });
      console.log(
        JSON.stringify({
          event: "webhook.deliver",
          attempted: deliveries.attempted,
          delivered: deliveries.delivered,
          failed: deliveries.failed,
        })
      );
    } catch (error) {
      // Outbox rows are already durable; a delivery failure is retried by the
      // next tick from the webhook_delivery table.
      console.error(
        JSON.stringify({
          event: "webhook.deliver.error",
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }

    try {
      const purge = await purgeOutboxEvents(db, {
        olderThanDays: OUTBOX_RETENTION_DAYS,
        limit: OUTBOX_PURGE_MAX_ROWS,
      });

      console.log(
        JSON.stringify({
          event: "outbox.purge",
          deleted: purge.deleted,
          batches: purge.batches,
          older_than_days: OUTBOX_RETENTION_DAYS,
        })
      );
    } catch (error) {
      // Retention is bookkeeping: a failed purge must not fail delivery.
      console.error(
        JSON.stringify({
          event: "outbox.purge.error",
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }

    try {
      const purge = await purgeWebhookDeliveries(db, {
        olderThanDays: WEBHOOK_DELIVERY_RETENTION_DAYS,
        limit: WEBHOOK_DELIVERY_PURGE_MAX_ROWS,
      });

      console.log(
        JSON.stringify({
          event: "webhook.purge",
          deleted: purge.deleted,
          batches: purge.batches,
          older_than_days: WEBHOOK_DELIVERY_RETENTION_DAYS,
        })
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "webhook.purge.error",
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }
  },

  /**
   * Fan-out point for downstream integrations. The handler acks valid
   * messages (including unknown event types) by not throwing.
   *
   * Malformed messages are never acked; the handler throws after processing
   * the rest of the batch so Cloudflare retries them (max_retries: 5) and
   * eventually routes them to `edgecart-outbox-dlq`. Valid messages in the
   * same batch are acked explicitly before the throw.
   */
  async queue(
    batch: MessageBatch<unknown>,
    _env: OutboxWorkerEnv,
    _ctx: ExecutionContext
  ): Promise<void> {
    let malformedMessageId: string | null = null;

    for (const message of batch.messages) {
      const event = validateOutboxMessage(message.body);

      if (!event) {
        console.error(
          JSON.stringify({
            event: "outbox.queue.invalid",
            message_id: message.id,
          })
        );
        malformedMessageId ??= message.id;
        continue;
      }

      console.log(
        JSON.stringify({
          event: "outbox.queue.delivered",
          event_id: event.id,
          event_type: event.event_type,
          store_id: event.store_id,
          aggregate_type: event.aggregate_type,
          aggregate_id: event.aggregate_id,
          attempts: event.attempts,
        })
      );

      message.ack();
    }

    if (malformedMessageId !== null) {
      throw new Error(
        `Malformed outbox queue message ${malformedMessageId}`
      );
    }
  },
};
