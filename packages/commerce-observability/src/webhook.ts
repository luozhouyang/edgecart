import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  lt,
  lte,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  CommerceError,
  isUniqueViolation,
  ID_PREFIX,
  newId,
  appliedRowCount,
  optionalString,
  toWebhookDeliveryDTO,
  toWebhookEndpointDTO,
  webhookDelivery,
  webhookEndpoint,
} from "@edgecart/commerce-core";
import type {
  ListParams,
  CommerceDatabase,
  Metadata,
  MetadataValue,
  WebhookDeliveryDTO,
  WebhookDeliveryRow,
  WebhookEndpointDTO,
  WebhookEndpointRow,
  OutboxEventDTO,
  WebhookDeliveryStatus,
} from "@edgecart/commerce-core";

export const WEBHOOK_ENDPOINT_LIMIT = 50;
export const WEBHOOK_MAX_ATTEMPTS = 5;
export const WEBHOOK_DELIVERY_BATCH = 20;
export const WEBHOOK_DELIVERY_TIMEOUT_MS = 10_000;
export const WEBHOOK_BACKOFF_MS = 30_000;
export const WEBHOOK_DELIVERY_RETENTION_DAYS = 30;
export const WEBHOOK_DELIVERY_PURGE_MAX_ROWS = 500;
const WEBHOOK_DELIVERY_PURGE_BATCH_SIZE = 100;
const WEBHOOK_MAX_BACKOFF_MS = 60 * 60_000;
const WEBHOOK_MAX_EVENTS = 50;
/** Exact event names; the literal `*` is handled separately as "all". */
const WEBHOOK_EVENT_PATTERN = /^[a-zA-Z0-9_.-]{1,100}$/;

export interface WebhookEndpointListResult {
  webhookEndpoints: WebhookEndpointDTO[];
  count: number;
}

export interface WebhookDeliveryListResult {
  webhookDeliveries: WebhookDeliveryDTO[];
  count: number;
}

export interface CreateWebhookEndpointRequest {
  url?: MetadataValue;
  events?: MetadataValue;
  description?: MetadataValue;
  active?: MetadataValue;
}

export interface UpdateWebhookEndpointRequest {
  url?: MetadataValue;
  events?: MetadataValue;
  description?: MetadataValue;
  active?: MetadataValue;
}

export async function createWebhookEndpointForStore(
  db: CommerceDatabase,
  storeId: string,
  body: CreateWebhookEndpointRequest
): Promise<WebhookEndpointDTO> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new CommerceError("invalid_data", "webhook endpoint must be an object");
  }
  const url = parseWebhookUrl(body.url);
  const events = parseWebhookEvents(body.events, ["*"]);
  const description = optionalString(body, "description", {
    maxLength: 500,
  });
  const active = parseActive(body.active, true);

  const [{ value }] = await db
    .select({ value: count() })
    .from(webhookEndpoint)
    .where(eq(webhookEndpoint.storeId, storeId));
  if (Number(value) >= WEBHOOK_ENDPOINT_LIMIT) {
    throw new CommerceError(
      "conflict",
      `A store can have at most ${WEBHOOK_ENDPOINT_LIMIT} webhook endpoints`
    );
  }

  const id = newId(ID_PREFIX.webhookEndpoint);
  const secret = generateWebhookSecret();

  try {
    await db.insert(webhookEndpoint).values({
      id,
      storeId,
      url,
      secret,
      description: description ?? null,
      events,
      active,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "conflict",
        "A webhook endpoint with this URL already exists"
      );
    }
    throw error;
  }

  const row = await getWebhookEndpointRow(db, storeId, id);
  return toWebhookEndpointDTO(row, { includeSecret: true });
}

export async function listWebhookEndpointsForStore(
  db: CommerceDatabase,
  storeId: string
): Promise<WebhookEndpointListResult> {
  const rows = await db
    .select()
    .from(webhookEndpoint)
    .where(eq(webhookEndpoint.storeId, storeId))
    .orderBy(desc(webhookEndpoint.createdAt));

  return {
    webhookEndpoints: rows.map((row) => toWebhookEndpointDTO(row)),
    count: rows.length,
  };
}

export async function getWebhookEndpointForStore(
  db: CommerceDatabase,
  storeId: string,
  endpointId: string
): Promise<WebhookEndpointDTO> {
  const row = await getWebhookEndpointRow(db, storeId, endpointId);
  return toWebhookEndpointDTO(row);
}

export async function updateWebhookEndpointForStore(
  db: CommerceDatabase,
  storeId: string,
  endpointId: string,
  body: UpdateWebhookEndpointRequest
): Promise<WebhookEndpointDTO> {
  const row = await getWebhookEndpointRow(db, storeId, endpointId);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new CommerceError("invalid_data", "webhook endpoint must be an object");
  }
  const patch: Partial<typeof webhookEndpoint.$inferInsert> = {};

  if (body.url !== undefined) {
    patch.url = parseWebhookUrl(body.url);
  }
  if (body.events !== undefined) {
    patch.events = parseWebhookEvents(body.events);
  }
  if (body.description !== undefined) {
    patch.description =
      optionalString(body, "description", { maxLength: 500 }) ?? null;
  }
  if (body.active !== undefined) {
    patch.active = parseActive(body.active);
  }

  if (Object.keys(patch).length === 0) {
    return toWebhookEndpointDTO(row);
  }

  try {
    await db
      .update(webhookEndpoint)
      .set(patch)
      .where(
        and(
          eq(webhookEndpoint.id, endpointId),
          eq(webhookEndpoint.storeId, storeId)
        )
      );
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "conflict",
        "A webhook endpoint with this URL already exists"
      );
    }
    throw error;
  }

  return toWebhookEndpointDTO(
    await getWebhookEndpointRow(db, storeId, endpointId)
  );
}

export async function rotateWebhookEndpointSecretForStore(
  db: CommerceDatabase,
  storeId: string,
  endpointId: string
): Promise<WebhookEndpointDTO> {
  await getWebhookEndpointRow(db, storeId, endpointId);
  const secret = generateWebhookSecret();

  await db
    .update(webhookEndpoint)
    .set({ secret })
    .where(
      and(
        eq(webhookEndpoint.id, endpointId),
        eq(webhookEndpoint.storeId, storeId)
      )
    );

  return toWebhookEndpointDTO(
    await getWebhookEndpointRow(db, storeId, endpointId),
    { includeSecret: true }
  );
}

export async function deleteWebhookEndpointForStore(
  db: CommerceDatabase,
  storeId: string,
  endpointId: string
): Promise<string> {
  await getWebhookEndpointRow(db, storeId, endpointId);
  await db
    .delete(webhookEndpoint)
    .where(
      and(
        eq(webhookEndpoint.id, endpointId),
        eq(webhookEndpoint.storeId, storeId)
      )
    );
  return endpointId;
}

export async function listWebhookDeliveriesForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { endpointId?: string; status?: string } = {}
): Promise<WebhookDeliveryListResult> {
  const conditions: SQL[] = [eq(webhookDelivery.storeId, storeId)];
  if (filters.endpointId) {
    conditions.push(eq(webhookDelivery.endpointId, filters.endpointId));
  }
  if (filters.status) {
    conditions.push(
      eq(webhookDelivery.status, filters.status as WebhookDeliveryStatus)
    );
  }
  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(webhookDelivery)
    .where(where);
  const rows = await db
    .select()
    .from(webhookDelivery)
    .where(where)
    .orderBy(desc(webhookDelivery.createdAt))
    .limit(params.limit)
    .offset(params.offset);

  return {
    webhookDeliveries: rows.map(toWebhookDeliveryDTO),
    count: Number(value),
  };
}

export interface PurgeWebhookDeliveriesOptions {
  olderThanDays?: number;
  limit?: number;
  nowMs?: number;
}

export interface PurgeWebhookDeliveriesResult {
  deleted: number;
  batches: number;
  older_than_days: number;
}

/**
 * Deletes terminal (`delivered`/`failed`) delivery rows in bounded batches so
 * the table does not grow without limit. Pending rows are never purged: they
 * are still retryable and are the worker's work queue.
 */
export async function purgeWebhookDeliveries(
  db: CommerceDatabase,
  options: PurgeWebhookDeliveriesOptions = {}
): Promise<PurgeWebhookDeliveriesResult> {
  const olderThanDays = Math.max(
    options.olderThanDays ?? WEBHOOK_DELIVERY_RETENTION_DAYS,
    1
  );
  const maxRows = Math.min(
    Math.max(options.limit ?? WEBHOOK_DELIVERY_PURGE_MAX_ROWS, 1),
    WEBHOOK_DELIVERY_PURGE_MAX_ROWS
  );
  const nowMs = options.nowMs ?? Date.now();
  const cutoff = new Date(
    nowMs - olderThanDays * 24 * 60 * 60 * 1000
  );

  let deleted = 0;
  let batches = 0;

  while (deleted < maxRows) {
    const batchLimit = Math.min(
      WEBHOOK_DELIVERY_PURGE_BATCH_SIZE,
      maxRows - deleted
    );
    const rows = await db
      .select({ id: webhookDelivery.id })
      .from(webhookDelivery)
      .where(
        and(
          inArray(webhookDelivery.status, ["delivered", "failed"]),
          lt(webhookDelivery.createdAt, cutoff)
        )
      )
      .orderBy(asc(webhookDelivery.createdAt))
      .limit(batchLimit);

    if (rows.length === 0) {
      break;
    }

    const result = await db
      .delete(webhookDelivery)
      .where(
        inArray(
          webhookDelivery.id,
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

/**
 * Turns one delivered outbox event into per-endpoint delivery rows. The
 * unique `(endpoint_id, event_id)` index makes queue redeliveries idempotent:
 * a repeated fan-out never creates a second delivery for the same endpoint.
 */
export async function fanOutWebhookDeliveriesForEvent(
  db: CommerceDatabase,
  event: OutboxEventDTO
): Promise<number> {
  if (!event?.store_id || !event.event_type) {
    return 0;
  }

  // One statement fans out to every matching endpoint. The unique
  // (endpoint_id, event_id) index turns a repeated queue delivery into a
  // no-op without reading and looping over endpoints in the Worker.
  const now = Date.now();
  const result = await db.run(sql`
    INSERT INTO webhook_delivery (
      id, store_id, endpoint_id, event_id, event_type, event, status,
      attempts, next_attempt_at, created_at, updated_at
    )
    SELECT
      'whdel_' || lower(hex(randomblob(16))),
      ${event.store_id},
      e.id,
      ${event.id},
      ${event.event_type},
      ${JSON.stringify(event)},
      'pending',
      0,
      ${now},
      ${now},
      ${now}
    FROM webhook_endpoint e
    WHERE e.store_id = ${event.store_id}
      AND e.active = 1
      AND (
        json_array_length(e.events) = 0
        OR EXISTS (
          SELECT 1 FROM json_each(e.events)
          WHERE value = '*' OR value = ${event.event_type}
        )
      )
    ON CONFLICT DO NOTHING
  `);

  return appliedRowCount(result);
}

export interface DeliverWebhooksOptions {
  limit?: number;
  now?: Date;
  /** Test seam; defaults to the runtime `fetch`. */
  fetcher?: typeof fetch;
}

export interface DeliverWebhooksResult {
  attempted: number;
  delivered: number;
  failed: number;
}

/**
 * Delivers due webhook rows with a per-row lease, bounded batch, and
 * exponential backoff. Delivery is at-least-once: a crash after the provider
 * accepts a request but before the row is marked delivered retries it.
 */
export async function deliverPendingWebhookDeliveries(
  db: CommerceDatabase,
  options: DeliverWebhooksOptions = {}
): Promise<DeliverWebhooksResult> {
  const now = options.now ?? new Date();
  const limit = Math.min(
    Math.max(options.limit ?? WEBHOOK_DELIVERY_BATCH, 1),
    WEBHOOK_DELIVERY_BATCH
  );
  const fetcher = options.fetcher ?? fetch;
  const rows = await db
    .select()
    .from(webhookDelivery)
    .where(
      and(
        eq(webhookDelivery.status, "pending"),
        lte(webhookDelivery.nextAttemptAt, now)
      )
    )
    .orderBy(webhookDelivery.nextAttemptAt)
    .limit(limit);

  if (rows.length === 0) {
    return { attempted: 0, delivered: 0, failed: 0 };
  }

  const endpointIds = [...new Set(rows.map((row) => row.endpointId))];
  const endpointRows = await db
    .select()
    .from(webhookEndpoint)
    .where(inArray(webhookEndpoint.id, endpointIds));
  const endpoints = new Map(
    endpointRows.map((row) => [row.id, row])
  );

  const leaseUntil = new Date(now.getTime() + WEBHOOK_DELIVERY_TIMEOUT_MS * 2);
  let delivered = 0;
  let failed = 0;

  for (const row of rows) {
    const claimed = await claimDelivery(db, row, now, leaseUntil);
    if (!claimed) {
      continue;
    }

    const endpoint = endpoints.get(row.endpointId);
    if (!endpoint || !endpoint.active) {
      await markDeliveryFailure(
        db,
        row,
        now,
        null,
        endpoint ? "Webhook endpoint is inactive" : "Webhook endpoint is missing"
      );
      failed += 1;
      continue;
    }

    try {
      const result = await sendWebhook(fetcher, endpoint, row);
      if (result.ok) {
        await markDelivered(db, row, now, result.status);
        delivered += 1;
      } else {
        await markDeliveryFailure(
          db,
          row,
          now,
          result.status,
          `Webhook responded with HTTP ${result.status}`
        );
        if (result.status === 410) {
          await db
            .update(webhookEndpoint)
            .set({ active: false })
            .where(eq(webhookEndpoint.id, endpoint.id));
        }
        failed += 1;
      }
    } catch (error) {
      await markDeliveryFailure(
        db,
        row,
        now,
        null,
        error instanceof Error ? error.message : String(error)
      );
      failed += 1;
    }
  }

  return { attempted: rows.length, delivered, failed };
}

/** HMAC-SHA256 over `<unix-seconds>.<raw-body>`, hex encoded. */
export async function signWebhookPayload(
  secret: string,
  timestamp: number,
  body: string
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${body}`)
  );
  return [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function buildWebhookRequestBody(event: OutboxEventDTO): string {
  return JSON.stringify({
    id: event.id,
    type: event.event_type,
    store_id: event.store_id,
    aggregate_type: event.aggregate_type,
    aggregate_id: event.aggregate_id,
    data: event.payload ?? {},
    created_at: event.created_at,
  });
}

export function parseWebhookUrl(value: MetadataValue | undefined): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new CommerceError("invalid_data", "url is required");
  }
  const raw = value.trim();
  if (raw.length > 2048) {
    throw new CommerceError("invalid_data", "url is too long");
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new CommerceError("invalid_data", "url must be an absolute URL");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new CommerceError(
      "invalid_data",
      "url must use http or https"
    );
  }
  if (parsed.username || parsed.password) {
    throw new CommerceError(
      "invalid_data",
      "url must not contain credentials"
    );
  }
  if (isPrivateHostname(parsed.hostname)) {
    throw new CommerceError(
      "invalid_data",
      "url must not target a private or local host"
    );
  }
  return parsed.toString();
}

export function parseWebhookEvents(
  value: MetadataValue | undefined,
  fallback?: string[]
): string[] {
  if (value === undefined || value === null) {
    if (fallback) {
      return [...fallback];
    }
    throw new CommerceError("invalid_data", "events is required");
  }
  if (!Array.isArray(value)) {
    throw new CommerceError(
      "invalid_data",
      "events must be an array of event types"
    );
  }
  if (value.length === 0) {
    throw new CommerceError(
      "invalid_data",
      "events must contain at least one event type"
    );
  }
  if (value.length > WEBHOOK_MAX_EVENTS) {
    throw new CommerceError(
      "invalid_data",
      `events can contain at most ${WEBHOOK_MAX_EVENTS} entries`
    );
  }

  const events = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") {
      throw new CommerceError(
        "invalid_data",
        "events must contain strings"
      );
    }
    const eventType = entry.trim();
    // Fan-out matches exact names (or every event via `*`); accepting a
    // pattern such as `order.*` would silently subscribe to nothing.
    if (eventType !== "*" && !WEBHOOK_EVENT_PATTERN.test(eventType)) {
      throw new CommerceError(
        "invalid_data",
        `Invalid event type: ${eventType} (use an exact name or "*")`
      );
    }
    events.add(eventType);
  }
  return [...events];
}

function generateWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `whsec_${[...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
}

function parseActive(value: MetadataValue | undefined, fallback?: boolean): boolean {
  if (value === undefined) {
    if (fallback !== undefined) {
      return fallback;
    }
    throw new CommerceError("invalid_data", "active is required");
  }
  if (typeof value !== "boolean") {
    throw new CommerceError("invalid_data", "active must be a boolean");
  }
  return value;
}

function isPrivateHostname(hostname: string): boolean {
  // WHATWG URLs keep a trailing dot ("localhost."), which is the same DNS
  // name as "localhost"; strip it before the lexical checks.
  const host = hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }

  if (host.includes(":")) {
    return (
      host === "::" ||
      host === "::1" ||
      host.startsWith("::ffff:") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fe80")
    );
  }

  return false;
}

async function getWebhookEndpointRow(
  db: CommerceDatabase,
  storeId: string,
  endpointId: string
): Promise<WebhookEndpointRow> {
  const [row] = await db
    .select()
    .from(webhookEndpoint)
    .where(
      and(
        eq(webhookEndpoint.id, endpointId),
        eq(webhookEndpoint.storeId, storeId)
      )
    )
    .limit(1);
  if (!row) {
    throw new CommerceError("not_found", "Webhook endpoint not found");
  }
  return row;
}

async function claimDelivery(
  db: CommerceDatabase,
  row: WebhookDeliveryRow,
  now: Date,
  leaseUntil: Date
): Promise<boolean> {
  const result = await db
    .update(webhookDelivery)
    .set({ nextAttemptAt: leaseUntil })
    .where(
      and(
        eq(webhookDelivery.id, row.id),
        eq(webhookDelivery.status, "pending"),
        eq(webhookDelivery.attempts, row.attempts),
        lte(webhookDelivery.nextAttemptAt, now)
      )
    )
    .run();
  return appliedRowCount(result) === 1;
}

async function markDelivered(
  db: CommerceDatabase,
  row: WebhookDeliveryRow,
  now: Date,
  responseStatus: number
): Promise<void> {
  await db
    .update(webhookDelivery)
    .set({
      status: "delivered",
      attempts: row.attempts + 1,
      responseStatus,
      lastAttemptAt: now,
      deliveredAt: now,
      error: null,
    })
    .where(
      and(
        eq(webhookDelivery.id, row.id),
        eq(webhookDelivery.status, "pending"),
        eq(webhookDelivery.attempts, row.attempts)
      )
    );
}

async function markDeliveryFailure(
  db: CommerceDatabase,
  row: WebhookDeliveryRow,
  now: Date,
  responseStatus: number | null,
  error: string
): Promise<void> {
  const attempts = row.attempts + 1;
  const exhausted = attempts >= WEBHOOK_MAX_ATTEMPTS;
  const backoffMs = Math.min(
    WEBHOOK_BACKOFF_MS * 2 ** Math.max(attempts - 1, 0),
    WEBHOOK_MAX_BACKOFF_MS
  );

  await db
    .update(webhookDelivery)
    .set({
      status: exhausted ? "failed" : "pending",
      attempts,
      nextAttemptAt: new Date(now.getTime() + backoffMs),
      lastAttemptAt: now,
      responseStatus,
      error: error.slice(0, 1000),
    })
    .where(
      and(
        eq(webhookDelivery.id, row.id),
        eq(webhookDelivery.status, "pending"),
        eq(webhookDelivery.attempts, row.attempts)
      )
    );
}

function metadataString(value: MetadataValue): string | null {
  return typeof value === "string" ? value : null;
}

function metadataObject(value: MetadataValue): Metadata {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value;
  }
  return {};
}

/**
 * Rebuilds the outbox event envelope stored on the delivery row. The column
 * stores the serialized `OutboxEventDTO`, but its type is the JSON payload
 * model; read the fields the delivery request needs explicitly.
 */
function storedOutboxEvent(row: WebhookDeliveryRow): OutboxEventDTO {
  const stored = row.event;
  return {
    id: row.eventId,
    store_id: row.storeId,
    event_type: row.eventType,
    aggregate_type: metadataString(stored.aggregate_type) ?? "",
    aggregate_id: metadataString(stored.aggregate_id) ?? "",
    payload: metadataObject(stored.payload),
    status: row.status,
    attempts: row.attempts,
    available_at: row.nextAttemptAt.toISOString(),
    processed_at: row.deliveredAt ? row.deliveredAt.toISOString() : null,
    error: row.error ?? null,
    metadata: {},
    created_at:
      metadataString(stored.created_at) ?? row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

async function sendWebhook(
  fetcher: typeof fetch,
  endpoint: WebhookEndpointRow,
  row: WebhookDeliveryRow
): Promise<{ ok: boolean; status: number }> {
  const event = storedOutboxEvent(row);
  const body = buildWebhookRequestBody(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signWebhookPayload(
    endpoint.secret,
    timestamp,
    body
  );

  const response = await fetcher(endpoint.url, {
    method: "POST",
    // Do not follow redirects: a webhook must not be able to pivot delivery
    // to another host.
    redirect: "manual",
    signal: AbortSignal.timeout(WEBHOOK_DELIVERY_TIMEOUT_MS),
    headers: {
      "content-type": "application/json",
      "user-agent": "EdgeCart-Webhooks/1.0",
      "x-edgecart-signature": `t=${timestamp},v1=${signature}`,
      "x-edgecart-event-id": row.eventId,
      "x-edgecart-event-type": row.eventType,
      "x-edgecart-delivery-id": row.id,
    },
    body,
  });

  return {
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
  };
}
