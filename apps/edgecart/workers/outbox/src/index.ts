import { cleanupOrphanUploads, CommerceError, createCommerceDatabase, deliverPendingEmailDeliveries, deliverPendingWebhookDeliveries, drainAllPendingOutbox, EMAIL_DELIVERY_BATCH, EMAIL_DELIVERY_PURGE_MAX_ROWS, EMAIL_DELIVERY_RETENTION_DAYS, fanOutEmailDeliveriesForEvent, fanOutWebhookDeliveriesForEvent, getOrderById, getOrderGuestTokenForStore, getStoreById, isGiftCardOrderMissingError, issueGiftCardsForOrder, listGiftCardsForOrder, OUTBOX_PURGE_MAX_ROWS, OUTBOX_RETENTION_DAYS, parseGiftCardPreviousKeys, purgeEmailDeliveries, purgeOutboxEvents, purgeWebhookDeliveries, reconcileGiftCardsForOrder, WEBHOOK_DELIVERY_BATCH, WEBHOOK_DELIVERY_PURGE_MAX_ROWS, WEBHOOK_DELIVERY_RETENTION_DAYS, type CommerceDatabase } from "@edgecart/commerce";
import type { EmailDeliveryDTO, EmailDeliveryOutcome, OrderDTO, OutboxEventDTO, StoreDTO, Metadata, MetadataValue } from "@edgecart/contract";
import {
  deliverPendingPluginDeliveries,
  fanOutPluginDeliveriesForEvent,
  PLUGIN_DELIVERY_BATCH,
  PLUGIN_DELIVERY_PURGE_MAX_ROWS,
  PLUGIN_DELIVERY_RETENTION_DAYS,
  purgePluginDeliveries,
  purgePluginHistory,
  PluginDeliveryTransportError,
  type ActionHookInvocationInput,
  type ActionHookRpcResult,
  type PluginDeliveryInvocation,
  type PluginDeliveryOutcome,
} from "@edgecart/plugin-runtime";
import { renderOrderConfirmationEmail } from "../../../src/lib/emails/order-confirmation";
import {
  createEmailTransportFromEnv,
  type EmailTransportEnv,
} from "../../../src/lib/emails/transport";
import type { EmailTransport } from "../../../src/lib/emails/types";
import { syncMarketplaceConnections } from "../../../src/server/marketplace/sync";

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

/**
 * Generated Worker bindings plus the SMTP secrets `wrangler types` cannot
 * infer. `PLUGIN_KERNEL` is typed from the kernel Worker's entrypoint because
 * type generation reads both `wrangler.jsonc` files.
 */
/**
 * The slice of the kernel RPC used by outbox delivery. The generated
 * `Env["PLUGIN_KERNEL"]` stub is assignable to it; tests provide a plain
 * implementation without emulating the RPC stub's callable-object surface.
 */
export interface PluginKernelClient {
  invokeActionHook(
    input: ActionHookInvocationInput
  ): Promise<ActionHookRpcResult>;
}

export type OutboxWorkerEnv = Omit<Env, "PLUGIN_KERNEL"> &
  EmailTransportEnv & {
    /**
     * Public storefront origin used to build order links in email. Falls back
     * to the store's `domain` when unset.
     */
    STOREFRONT_URL?: string;
    PLUGIN_KERNEL?: PluginKernelClient;
    /**
     * Product-image bucket swept for orphaned objects. Declared here (rather
     * than relying on generated types) so the worker also typechecks before
     * `wrangler types` is rerun after adding the binding.
     */
    UPLOADS?: R2Bucket;
    /** When unset or not "false", cleanup counts candidates without deleting. */
    UPLOAD_CLEANUP_DRY_RUN?: string;
  };

type ValidatedOutboxMessage = OutboxEventDTO;

/**
 * Queue messages are produced from `OutboxEventDTO` but arrive as untrusted
 * JSON, so every routing field is read defensively from metadata values.
 */
function isRecord(value: MetadataValue | undefined): value is Metadata {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: MetadataValue | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Validates the minimum routing fields of a queue message. Everything else in
 * the payload is deliberately optional so older consumers tolerate new
 * fields, and unknown event types are accepted (and acked) for forward
 * compatibility: a producer rolling out a new event type must not poison the
 * queue for existing consumers.
 */
function validateOutboxMessage(
  body: MetadataValue
): ValidatedOutboxMessage | null {
  if (!isRecord(body)) {
    return null;
  }

  const id = nonEmptyString(body.id);
  const eventType = nonEmptyString(body.eventType);
  const storeId = nonEmptyString(body.storeId);
  if (!id || !eventType || !storeId) {
    return null;
  }

  const createdAt =
    nonEmptyString(body.createdAt) ?? new Date().toISOString();

  return {
    id,
    eventType: eventType,
    storeId: storeId,
    aggregateType: nonEmptyString(body.aggregateType) ?? "",
    aggregateId: nonEmptyString(body.aggregateId) ?? "",
    payload: isRecord(body.payload) ? body.payload : {},
    status: nonEmptyString(body.status) ?? "processed",
    attempts: typeof body.attempts === "number" ? body.attempts : 0,
    availableAt: nonEmptyString(body.availableAt) ?? createdAt,
    processedAt: nonEmptyString(body.processedAt),
    error: nonEmptyString(body.error),
    metadata: isRecord(body.metadata) ? body.metadata : {},
    createdAt: createdAt,
    updatedAt: nonEmptyString(body.updatedAt) ?? createdAt,
  };
}

/**
 * Durable gift-card side effects keyed off outbox events. Running before the
 * event is marked processed means a missing encryption key or a D1 failure
 * leaves the event pending for the next tick; an idempotent retry is safe.
 */
async function processGiftCardOutboxEvent(
  db: CommerceDatabase,
  env: OutboxWorkerEnv,
  event: OutboxEventDTO
): Promise<void> {
  const orderId =
    typeof event.payload?.order_id === "string"
      ? event.payload.order_id
      : event.aggregateType === "order"
        ? event.aggregateId
        : null;
  if (!orderId) {
    return;
  }

  const isIssuanceEvent =
    event.eventType === "payment.captured" ||
    event.eventType === "order.created";
  const isReconcileEvent =
    event.eventType === "payment.refunded" ||
    event.eventType === "order.refunded" ||
    event.eventType === "order.canceled" ||
    event.eventType === "order.edited";
  if (!isIssuanceEvent && !isReconcileEvent) {
    return;
  }

  const keyring = {
    encryptionKey: env.GIFT_CARD_ENCRYPTION_KEY,
    previousEncryptionKeys: parseGiftCardPreviousKeys(
      env.GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
    ),
  };
  try {
    if (isReconcileEvent) {
      await reconcileGiftCardsForOrder(db, event.storeId, orderId, keyring);
    }
    // A captured order.created/payment.captured issues fresh units; an edit
    // that added units without new money due also catches up here.
    if (isIssuanceEvent || event.eventType === "order.edited") {
      await issueGiftCardsForOrder(db, event.storeId, orderId, keyring);
    }
  } catch (error) {
    if (isGiftCardOrderMissingError(error)) {
      console.error(
        `[gift-cards] skipping ${event.eventType} for deleted order ${orderId} (store ${event.storeId}, event ${event.id})`
      );
      return;
    }
    throw error;
  }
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
    const db = createCommerceDatabase(env.DB);
    let webhookDeliveries = 0;
    let emailDeliveries = 0;
    let pluginDeliveries = 0;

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
        // The order-confirmation email is fanned out the same way; the unique
        // (store_id, order_id, template) index makes repeated fan-out a no-op.
        emailDeliveries += await fanOutEmailDeliveriesForEvent(db, event);
        // Action hooks are queued per active installation; the unique
        // (installation_id, event_id) index makes repeated fan-out a no-op.
        pluginDeliveries += await fanOutPluginDeliveriesForEvent(db, event);
        // Gift-card issuance/reconciliation is durable here: the event stays
        // pending when issuance fails (for example a missing encryption key)
        // and the retry is idempotent.
        await processGiftCardOutboxEvent(db, env, event);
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
        webhookDeliveries: webhookDeliveries,
        email_deliveries: emailDeliveries,
        plugin_deliveries: pluginDeliveries,
        errorCount: result.errorCount,
        failedStoreIds: failedStoreIds,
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

    const emailTransport = createEmailTransportFromEnv(env);
    if (!emailTransport) {
      // Without a transport queued rows stay `pending`; enabling email later
      // sends them instead of losing them.
      console.log(
        JSON.stringify({
          event: "email.deliver.skipped",
          reason: "no email transport configured",
        })
      );
    } else {
      try {
        const deliveries = await deliverPendingEmailDeliveries(db, {
          limit: EMAIL_DELIVERY_BATCH,
          deliver: (delivery) =>
            deliverOrderConfirmationEmail(
              db,
              env,
              delivery,
              emailTransport
            ),
        });
        console.log(
          JSON.stringify({
            event: "email.deliver",
            provider: emailTransport.provider,
            attempted: deliveries.attempted,
            sent: deliveries.sent,
            failed: deliveries.failed,
            skipped: deliveries.skipped,
          })
        );
      } catch (error) {
        // Pending email rows remain durable; a failed sweep is retried by the
        // next tick.
        console.error(
          JSON.stringify({
            event: "email.deliver.error",
            error: error instanceof Error ? error.message : String(error),
          })
        );
      }
    }

    if (!env.PLUGIN_KERNEL) {
      // Like email without a transport: queued rows stay pending, so binding
      // the kernel later delivers them instead of dropping them.
      console.log(
        JSON.stringify({
          event: "plugin.deliver.skipped",
          reason: "plugin kernel is not configured",
        })
      );
    } else {
      const pluginKernel = env.PLUGIN_KERNEL;
      try {
        const deliveries = await deliverPendingPluginDeliveries(db, {
          limit: PLUGIN_DELIVERY_BATCH,
          invoke: (invocation) =>
            invokePluginDelivery(pluginKernel, invocation),
        });
        console.log(
          JSON.stringify({
            event: "plugin.deliver",
            attempted: deliveries.attempted,
            delivered: deliveries.delivered,
            failed: deliveries.failed,
            skipped: deliveries.skipped,
          })
        );
      } catch (error) {
        // Pending rows remain durable; a failed sweep is retried next tick.
        console.error(
          JSON.stringify({
            event: "plugin.deliver.error",
            error: error instanceof Error ? error.message : String(error),
          })
        );
      }
    }

    try {
      const marketplace = await syncMarketplaceConnections({
        db,
        env: env as unknown as Env,
        limit: 5,
      });
      console.log(
        JSON.stringify({
          event: "marketplace.sync",
          stores: marketplace.stores,
          updated: marketplace.updated,
          failed: marketplace.failed,
        })
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "marketplace.sync.error",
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

    try {
      const purge = await purgeEmailDeliveries(db, {
        olderThanDays: EMAIL_DELIVERY_RETENTION_DAYS,
        limit: EMAIL_DELIVERY_PURGE_MAX_ROWS,
      });

      console.log(
        JSON.stringify({
          event: "email.purge",
          deleted: purge.deleted,
          batches: purge.batches,
          older_than_days: EMAIL_DELIVERY_RETENTION_DAYS,
        })
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "email.purge.error",
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }

    try {
      const purge = await purgePluginDeliveries(db, {
        olderThanDays: PLUGIN_DELIVERY_RETENTION_DAYS,
        limit: PLUGIN_DELIVERY_PURGE_MAX_ROWS,
      });

      console.log(
        JSON.stringify({
          event: "plugin.purge",
          deleted: purge.deleted,
          batches: purge.batches,
          older_than_days: PLUGIN_DELIVERY_RETENTION_DAYS,
        })
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "plugin.purge.error",
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }

    try {
      const history = await purgePluginHistory(db);
      console.log(
        JSON.stringify({
          event: "plugin.history.purge",
          invocations: history.invocations,
          audit: history.audit,
          rate_limits: history.rate_limits,
        })
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          event: "plugin.history.purge.error",
          error: error instanceof Error ? error.message : String(error),
        })
      );
    }

    if (!env.UPLOADS) {
      // Without the bucket binding the sweep cannot do anything; uploads stay
      // registered and are cleaned once the binding is configured.
      console.log(
        JSON.stringify({
          event: "upload.cleanup.skipped",
          reason: "UPLOADS binding is not configured",
        })
      );
    } else {
      try {
        const cleanup = await cleanupOrphanUploads(
          db,
          env.UPLOADS,
          new Date(),
          50,
          undefined,
          { dryRun: String(env.UPLOAD_CLEANUP_DRY_RUN ?? "true") !== "false" }
        );
        console.log(
          JSON.stringify({
            event: "upload.cleanup",
            scanned: cleanup.scanned,
            deleted: cleanup.deleted,
            kept: cleanup.kept,
          })
        );
      } catch (error) {
        // Cleanup is bookkeeping: a failed sweep must not fail delivery.
        console.error(
          JSON.stringify({
            event: "upload.cleanup.error",
            error: error instanceof Error ? error.message : String(error),
          })
        );
      }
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
    batch: MessageBatch<MetadataValue>,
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
            messageId: message.id,
          })
        );
        malformedMessageId ??= message.id;
        continue;
      }

      console.log(
        JSON.stringify({
          event: "outbox.queue.delivered",
          eventId: event.id,
          eventType: event.eventType,
          storeId: event.storeId,
          aggregateType: event.aggregateType,
          aggregateId: event.aggregateId,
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

/**
 * Runs one action hook for one installation through the plugin kernel. A
 * missing result means the installation was disabled or uninstalled after
 * fan-out: that is permanent, so the row is skipped instead of retried.
 */
async function invokePluginDelivery(
  kernel: PluginKernelClient,
  invocation: PluginDeliveryInvocation
): Promise<PluginDeliveryOutcome> {
  let result: Awaited<ReturnType<typeof kernel.invokeActionHook>>;
  try {
    result = await kernel.invokeActionHook({
      storeId: invocation.storeId,
      installId: invocation.installId,
      hook: invocation.hook,
      eventId: invocation.eventId,
      requestId: `plugin-delivery:${invocation.deliveryId}`,
      payloadJson: JSON.stringify(invocation.payload),
    });
  } catch (error) {
    // Kernel/service failures are infrastructure: retry without consuming a
    // plugin failure attempt.
    throw new PluginDeliveryTransportError(
      error instanceof Error ? error.message : String(error)
    );
  }
  if (result.status === "inactive") {
    return {
      ok: false,
      permanent: true,
      error: "Plugin installation is not active",
    };
  }
  if (result.status === "ok") {
    return { ok: true };
  }
  return { ok: false, error: result.error };
}

/**
 * Composes and sends one queued email, reporting the transport outcome back
 * to the delivery queue (which owns retries/backoff).
 *
 * Permanent failures — unsupported template, deleted order/store, recipient
 * opted out — are reported as `permanent` so the row is skipped instead of
 * retried. Transport failures stay retryable.
 */
export async function deliverOrderConfirmationEmail(
  db: CommerceDatabase,
  env: OutboxWorkerEnv,
  delivery: EmailDeliveryDTO,
  transport: EmailTransport
): Promise<EmailDeliveryOutcome> {
  if (delivery.template !== "order_confirmation") {
    return {
      ok: false,
      permanent: true,
      error: `Unsupported email template: ${delivery.template}`,
    };
  }

  let order: OrderDTO;
  let store: StoreDTO;
  let guestToken: string | null;
  let giftCards: Awaited<ReturnType<typeof listGiftCardsForOrder>>;
  try {
    [order, store, guestToken, giftCards] = await Promise.all([
      getOrderById(db, delivery.storeId, delivery.orderId),
      getStoreById(db, delivery.storeId),
      getOrderGuestTokenForStore(
        db,
        delivery.storeId,
        delivery.orderId
      ),
      listGiftCardsForOrder(db, delivery.storeId, delivery.orderId, {
        status: "active",
      }),
    ]);
  } catch (error) {
    if (error instanceof CommerceError && error.type === "not_found") {
      return {
        ok: false,
        permanent: true,
        error: "Order or store was deleted before the email was sent",
      };
    }
    throw error;
  }

  if (order.noNotification === true) {
    return {
      ok: false,
      permanent: true,
      error: "Order opted out of notifications",
    };
  }

  const message = renderOrderConfirmationEmail({
    storeName: store.name,
    orderNumber: String(order.displayId),
    orderUrl: buildOrderUrl(env, store, order, guestToken),
    order,
    giftCards,
  });

  const sent = await transport.send({
    to: delivery.recipient,
    fromName: store.name,
    subject: message.subject,
    html: message.html,
    text: message.text,
  });

  return {
    ok: true,
    provider: transport.provider,
    messageId: sent.messageId,
  };
}

/**
 * Builds the public order link. Guest tokens travel in the URL fragment so
 * they never reach the server, logs, or a `Referer` header.
 */
export function buildOrderUrl(
  env: Pick<OutboxWorkerEnv, "STOREFRONT_URL">,
  store: Pick<StoreDTO, "domain">,
  order: Pick<OrderDTO, "id">,
  guestToken: string | null
): string | null {
  const configured = env.STOREFRONT_URL?.trim();
  const domain = store.domain
    ?.trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  const base = configured
    ? configured.replace(/\/+$/, "")
    : domain
      ? `https://${domain}`
      : "";
  if (!base) {
    return null;
  }

  const url = `${base}/order/${encodeURIComponent(order.id)}`;
  return guestToken
    ? `${url}#token=${encodeURIComponent(guestToken)}`
    : url;
}
