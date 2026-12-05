import { and, desc, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import type { CommerceDatabase } from "@edgecart/commerce";
import { CommerceError } from "@edgecart/commerce";
import {
  decryptMarketplaceToken,
  encryptMarketplaceToken,
  MarketplaceApiError,
  type MarketplaceApi,
} from "@edgecart/marketplace-api";
import type { MarketplaceTokenResponse } from "@edgecart/marketplace-contract";
import type {
  MarketplaceConnectPollDTO,
  MarketplaceConnectStartDTO,
  MarketplaceConnectionDTO,
} from "@edgecart/contract";
import {
  newId,
  ID_PREFIX,
  toMarketplaceConnectPollDTO,
  toMarketplaceConnectStartDTO,
  toMarketplaceConnectionDTO,
  type MarketplaceConnectionRow,
} from "@edgecart/commerce";
import {
  pluginMarketplaceRevocation,
  pluginMarketplaceUpdate,
  pluginRelease,
  store,
  storeMarketplaceConnectAttempt,
  storeMarketplaceConnection,
} from "@edgecart/commerce/schema";
import { marketplaceClient, marketplaceConfig } from "./config";
import { isMarketplaceAuthError, marketplaceError } from "./errors";

const DEFAULT_SCOPES = [
  "catalog:read",
  "artifact:read",
  "updates:read",
  "revocations:read",
  "telemetry:write",
] as const;
const ACCESS_REFRESH_WINDOW_MS = 60_000;
// Keep the lock well above the marketplace request timeout (30s). Otherwise a
// timed-out refresh can release the lock while the marketplace has already
// rotated the single-use refresh token.
const REFRESH_LOCK_MS = 90_000;
const EXCHANGE_STALE_MS = 60_000;
// When another isolate owns the refresh lock, wait briefly for its rotated
// token instead of failing every request that raced with it.
const REFRESH_WAIT_MS = 5_000;
const REFRESH_POLL_MS = 100;

/**
 * In-isolate single-flight map. Requests to the same connection inside one
 * isolate share one refresh; across isolates the D1 lock plus the bounded
 * read poll below coordinate.
 */
const refreshInFlight = new Map<string, Promise<string>>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The verification URI is rendered as a link in the admin UI. Only allow the
 * configured marketplace origin so a compromised response cannot inject a
 * javascript:/data: URL or redirect the operator to a different host.
 */
function assertVerificationUri(value: string | undefined, origin: string, field: string): string {
  if (!value) {
    throw new CommerceError("invalid_data", `Marketplace response is missing ${field}`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CommerceError("invalid_data", `Marketplace response has an invalid ${field}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new CommerceError("invalid_data", `Marketplace response has an invalid ${field}`);
  }
  if (url.origin !== new URL(origin).origin) {
    throw new CommerceError(
      "invalid_data",
      `Marketplace response ${field} points at a different origin`
    );
  }
  return url.toString();
}

export async function getMarketplaceConnection(
  db: CommerceDatabase,
  storeId: string
): Promise<MarketplaceConnectionRow | null> {
  const rows = await db
    .select()
    .from(storeMarketplaceConnection)
    .where(eq(storeMarketplaceConnection.storeId, storeId))
    .limit(1);
  return rows[0] ?? null;
}

export async function getMarketplaceConnectionDTO(
  db: CommerceDatabase,
  storeId: string,
  configuredOrigin?: string
): Promise<MarketplaceConnectionDTO | null> {
  const row = await getMarketplaceConnection(db, storeId);
  return row
    ? toMarketplaceConnectionDTO(row, {
        resetRequired:
          configuredOrigin !== undefined &&
          row.marketplaceOrigin !== configuredOrigin,
      })
    : null;
}

async function hasMarketplaceReleases(
  db: CommerceDatabase,
  origin: string
): Promise<boolean> {
  const rows = await db
    .select({ id: pluginRelease.id })
    .from(pluginRelease)
    .where(
      and(
        eq(pluginRelease.source, "marketplace"),
        eq(pluginRelease.marketplaceOrigin, origin)
      )
    )
    .limit(1);
  return rows.length > 0;
}

async function storeLabel(
  db: CommerceDatabase,
  storeId: string
): Promise<string> {
  const rows = await db
    .select({ name: store.name })
    .from(store)
    .where(eq(store.id, storeId))
    .limit(1);
  return rows[0]?.name ?? storeId;
}

export async function startMarketplaceConnection(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
  actorId?: string;
}): Promise<MarketplaceConnectStartDTO> {
  const config = marketplaceConfig(input.env);
  const existing = await getMarketplaceConnection(input.db, input.storeId);
  if (existing?.status === "active") {
    throw new CommerceError(
      "conflict",
      "This store is already connected to the marketplace",
      "marketplace_already_connected"
    );
  }
  if (
    existing &&
    existing.marketplaceOrigin !== config.origin &&
    (await hasMarketplaceReleases(input.db, existing.marketplaceOrigin))
  ) {
    throw new CommerceError(
      "conflict",
      "MARKETPLACE_ORIGIN changed after releases were imported; uninstall and reset this store's marketplace connection",
      "marketplace_origin_changed"
    );
  }

  const now = new Date();
  await input.db
    .update(storeMarketplaceConnectAttempt)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(storeMarketplaceConnectAttempt.storeId, input.storeId),
        inArray(storeMarketplaceConnectAttempt.status, [
          "pending",
          "exchanging",
        ])
      )
    );

  let response;
  try {
    const client = marketplaceClient(config);
    response = await client.requestDeviceAuthorization({
      client_id: "edgecart-instance",
      instance_origin: new URL(input.env.BETTER_AUTH_URL).origin,
      store_id: input.storeId,
      store_label: await storeLabel(input.db, input.storeId),
      scopes: [...DEFAULT_SCOPES],
    });
  } catch (error) {
    throw marketplaceError(error);
  }

  const verificationUri = assertVerificationUri(
    response.verification_uri,
    config.origin,
    "verification_uri"
  );
  const verificationUriComplete = response.verification_uri_complete
    ? assertVerificationUri(
        response.verification_uri_complete,
        config.origin,
        "verification_uri_complete"
      )
    : null;

  const expiresAt = new Date(now.getTime() + response.expires_in * 1000);
  const attemptId = newId(ID_PREFIX.marketplaceConnectAttempt);
  await input.db.insert(storeMarketplaceConnectAttempt).values({
    id: attemptId,
    storeId: input.storeId,
    marketplaceOrigin: config.origin,
    deviceCodeCipher: await encryptMarketplaceToken(
      config.tokenKey,
      response.device_code
    ),
    userCode: response.user_code,
    verificationUri,
    intervalSeconds: response.interval,
    expiresAt,
    status: "pending",
    createdBy: input.actorId ?? null,
  });

  return toMarketplaceConnectStartDTO({
    attemptId,
    userCode: response.user_code,
    verificationUri,
    verificationUriComplete,
    expiresAt,
    intervalSeconds: response.interval,
  });
}

async function finishAttempt(
  db: CommerceDatabase,
  attemptId: string,
  status: "approved" | "denied" | "expired" | "cancelled",
  from: Array<"pending" | "exchanging"> = ["pending", "exchanging"]
): Promise<boolean> {
  const rows = await db
    .update(storeMarketplaceConnectAttempt)
    .set({ status })
    .where(
      and(
        eq(storeMarketplaceConnectAttempt.id, attemptId),
        inArray(storeMarketplaceConnectAttempt.status, from)
      )
    )
    .returning({ id: storeMarketplaceConnectAttempt.id });
  return rows.length > 0;
}

export async function pollMarketplaceConnection(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
}): Promise<MarketplaceConnectPollDTO> {
  const config = marketplaceConfig(input.env);
  const attempts = await input.db
    .select()
    .from(storeMarketplaceConnectAttempt)
    .where(
      and(
        eq(storeMarketplaceConnectAttempt.storeId, input.storeId),
        inArray(storeMarketplaceConnectAttempt.status, [
          "pending",
          "exchanging",
        ])
      )
    )
    .orderBy(desc(storeMarketplaceConnectAttempt.createdAt))
    .limit(1);
  const attempt = attempts[0];
  if (!attempt) {
    const connection = await getMarketplaceConnection(input.db, input.storeId);
    if (connection?.status === "active") {
      return toMarketplaceConnectPollDTO({
        status: "connected",
        intervalSeconds: 0,
        connection,
      });
    }
    throw new CommerceError(
      "not_found",
      "No marketplace connection attempt is pending",
      "marketplace_connect_attempt_missing"
    );
  }
  if (attempt.marketplaceOrigin !== config.origin) {
    await finishAttempt(input.db, attempt.id, "cancelled");
    throw new CommerceError(
      "conflict",
      "MARKETPLACE_ORIGIN changed; start a new marketplace connection",
      "marketplace_origin_changed"
    );
  }
  if (attempt.expiresAt.getTime() <= Date.now()) {
    await finishAttempt(input.db, attempt.id, "expired");
    return toMarketplaceConnectPollDTO({
      status: "expired",
      intervalSeconds: 0,
      connection: null,
    });
  }
  if (attempt.status === "exchanging") {
    // A previous invocation died between claiming the device code and
    // recording the result. Give it a bounded window, then reclaim.
    if (Date.now() - attempt.updatedAt.getTime() < EXCHANGE_STALE_MS) {
      return toMarketplaceConnectPollDTO({
        status: "pending",
        intervalSeconds: attempt.intervalSeconds,
        connection: null,
      });
    }
    const reclaimed = await input.db
      .update(storeMarketplaceConnectAttempt)
      .set({ status: "pending" })
      .where(
        and(
          eq(storeMarketplaceConnectAttempt.id, attempt.id),
          eq(storeMarketplaceConnectAttempt.status, "exchanging")
        )
      )
      .returning({ id: storeMarketplaceConnectAttempt.id });
    if (!reclaimed[0]) {
      return toMarketplaceConnectPollDTO({
        status: "pending",
        intervalSeconds: attempt.intervalSeconds,
        connection: null,
      });
    }
  }

  const claimed = await input.db
    .update(storeMarketplaceConnectAttempt)
    .set({ status: "exchanging" })
    .where(
      and(
        eq(storeMarketplaceConnectAttempt.id, attempt.id),
        eq(storeMarketplaceConnectAttempt.status, "pending")
      )
    )
    .returning({ id: storeMarketplaceConnectAttempt.id });
  if (!claimed[0]) {
    return toMarketplaceConnectPollDTO({
      status: "pending",
      intervalSeconds: attempt.intervalSeconds,
      connection: null,
    });
  }

  const retryPending = async (intervalSeconds: number) => {
    await input.db
      .update(storeMarketplaceConnectAttempt)
      .set({ status: "pending", intervalSeconds })
      .where(
        and(
          eq(storeMarketplaceConnectAttempt.id, attempt.id),
          eq(storeMarketplaceConnectAttempt.status, "exchanging")
        )
      );
    return toMarketplaceConnectPollDTO({
      status: "pending",
      intervalSeconds,
      connection: null,
    });
  };

  let tokens: MarketplaceTokenResponse;
  try {
    const deviceCode = await decryptMarketplaceToken(
      config.tokenKey,
      attempt.deviceCodeCipher,
      config.previousTokenKeys
    );
    tokens = await marketplaceClient(config).pollDeviceToken(deviceCode);
  } catch (error) {
    if (error instanceof MarketplaceApiError && error.code === "authorization_pending") {
      return await retryPending(attempt.intervalSeconds);
    }
    if (error instanceof MarketplaceApiError && error.code === "slow_down") {
      return await retryPending(Math.min(attempt.intervalSeconds + 5, 60));
    }
    if (error instanceof MarketplaceApiError && error.code === "access_denied") {
      await finishAttempt(input.db, attempt.id, "denied", ["exchanging"]);
      return toMarketplaceConnectPollDTO({
        status: "denied",
        intervalSeconds: 0,
        connection: null,
      });
    }
    if (
      error instanceof MarketplaceApiError &&
      (error.code === "expired_token" ||
        error.code === "invalid_grant" ||
        error.code === "invalid_client")
    ) {
      await finishAttempt(input.db, attempt.id, "expired", ["exchanging"]);
      return toMarketplaceConnectPollDTO({
        status: "expired",
        intervalSeconds: 0,
        connection: null,
      });
    }
    if (error instanceof CommerceError) {
      await finishAttempt(input.db, attempt.id, "cancelled", ["exchanging"]);
      throw error;
    }
    await retryPending(attempt.intervalSeconds);
    throw marketplaceError(error);
  }

  if (
    tokens.connection.store_id !== input.storeId ||
    tokens.connection.marketplace_origin !== config.origin ||
    tokens.marketplace.origin !== config.origin
  ) {
    await finishAttempt(input.db, attempt.id, "cancelled", ["exchanging"]);
    throw new CommerceError(
      "conflict",
      "Marketplace returned a token for a different store or origin",
      "marketplace_token_mismatch"
    );
  }

  const now = new Date();
  const accessExpiresAt = new Date(now.getTime() + tokens.expires_in * 1000);
  const refreshExpiresAt =
    tokens.refresh_expires_in !== undefined
      ? new Date(now.getTime() + tokens.refresh_expires_in * 1000)
      : null;
  const scopes = tokens.connection.scopes?.length
    ? tokens.connection.scopes
    : tokens.scope.split(/\s+/).filter(Boolean);
  const existing = await getMarketplaceConnection(input.db, input.storeId);
  const originChanged =
    existing !== null && existing.marketplaceOrigin !== config.origin;
  if (
    existing &&
    originChanged &&
    (await hasMarketplaceReleases(input.db, existing.marketplaceOrigin))
  ) {
    await finishAttempt(input.db, attempt.id, "cancelled", ["exchanging"]);
    throw new CommerceError(
      "conflict",
      "MARKETPLACE_ORIGIN changed after releases were imported; uninstall and reset this store's marketplace connection",
      "marketplace_origin_changed"
    );
  }
  if (existing && originChanged) {
    // Nothing was imported from the old origin, so its receipts and update
    // rows are safe to discard and the new feed starts at cursor 0.
    await input.db
      .delete(pluginMarketplaceRevocation)
      .where(
        and(
          eq(pluginMarketplaceRevocation.storeId, input.storeId),
          eq(
            pluginMarketplaceRevocation.marketplaceOrigin,
            existing.marketplaceOrigin
          )
        )
      );
    await input.db
      .delete(pluginMarketplaceUpdate)
      .where(eq(pluginMarketplaceUpdate.storeId, input.storeId));
  }
  const values = {
    marketplaceOrigin: config.origin,
    remoteConnectionId: tokens.connection.id,
    status: "active" as const,
    ...(originChanged ? { revocationCursor: 0, revocationEpoch: 0 } : {}),
    scopes,
    accessTokenCipher: await encryptMarketplaceToken(
      config.tokenKey,
      tokens.access_token
    ),
    refreshTokenCipher: tokens.refresh_token
      ? await encryptMarketplaceToken(config.tokenKey, tokens.refresh_token)
      : null,
    accessExpiresAt,
    refreshExpiresAt,
    refreshLockUntil: null,
    telemetryEnabled:
      scopes.includes("telemetry:write") &&
      (existing?.marketplaceOrigin === config.origin
        ? existing.telemetryEnabled
        : false),
    nextSyncAt: new Date(now.getTime() + 15 * 60_000),
    lastError: null,
    connectedBy: attempt.createdBy,
  };

  let connection: MarketplaceConnectionRow | undefined;
  if (existing) {
    const rows = await input.db
      .update(storeMarketplaceConnection)
      .set(values)
      .where(eq(storeMarketplaceConnection.id, existing.id))
      .returning();
    connection = rows[0];
  } else {
    const rows = await input.db
      .insert(storeMarketplaceConnection)
      .values({
        id: newId(ID_PREFIX.marketplaceConnection),
        storeId: input.storeId,
        ...values,
      })
      .onConflictDoNothing()
      .returning();
    connection =
      rows[0] ?? (await getMarketplaceConnection(input.db, input.storeId)) ?? undefined;
  }
  if (!connection) {
    await finishAttempt(input.db, attempt.id, "cancelled", ["exchanging"]);
    throw new CommerceError(
      "unexpected_state",
      "Marketplace connection could not be saved",
      "marketplace_connection_save_failed"
    );
  }

  await finishAttempt(input.db, attempt.id, "approved", ["exchanging"]);
  await input.db
    .update(storeMarketplaceConnectAttempt)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(storeMarketplaceConnectAttempt.storeId, input.storeId),
        inArray(storeMarketplaceConnectAttempt.status, [
          "pending",
          "exchanging",
        ]),
        ne(storeMarketplaceConnectAttempt.id, attempt.id)
      )
    );

  return toMarketplaceConnectPollDTO({
    status: "connected",
    intervalSeconds: 0,
    connection,
  });
}

export async function cancelMarketplaceConnection(
  db: CommerceDatabase,
  storeId: string
): Promise<void> {
  await db
    .update(storeMarketplaceConnectAttempt)
    .set({ status: "cancelled" })
    .where(
      and(
        eq(storeMarketplaceConnectAttempt.storeId, storeId),
        inArray(storeMarketplaceConnectAttempt.status, [
          "pending",
          "exchanging",
        ])
      )
    );
}

export async function disconnectMarketplaceConnection(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
}): Promise<void> {
  const connection = await getMarketplaceConnection(input.db, input.storeId);
  if (!connection) return;
  try {
    const { client } = await marketplaceConnectionClient({
      db: input.db,
      env: input.env,
      storeId: input.storeId,
    });
    await client.disconnect();
  } catch {
    // Local disconnect wins even when the marketplace is unreachable.
  }
  await input.db
    .update(storeMarketplaceConnection)
    .set({
      status: "disconnected",
      accessTokenCipher: null,
      refreshTokenCipher: null,
      accessExpiresAt: null,
      refreshExpiresAt: null,
      refreshLockUntil: null,
      lastError: null,
    })
    .where(eq(storeMarketplaceConnection.id, connection.id));
}

export async function markMarketplaceReauthRequired(
  db: CommerceDatabase,
  connectionId: string,
  observedRefreshTokenCipher: string | null,
  error: unknown
): Promise<void> {
  const message =
    error instanceof Error ? error.message : "Marketplace authorization expired";
  // CAS on the token observed by the failed sync. A reconnect may have
  // replaced the row while the request was in flight; never wipe newer tokens.
  await db
    .update(storeMarketplaceConnection)
    .set({
      status: "reauth_required",
      lastError: message,
      accessTokenCipher: null,
      refreshTokenCipher: null,
      accessExpiresAt: null,
      refreshExpiresAt: null,
      refreshLockUntil: null,
    })
    .where(
      and(
        eq(storeMarketplaceConnection.id, connectionId),
        observedRefreshTokenCipher === null
          ? isNull(storeMarketplaceConnection.refreshTokenCipher)
          : eq(
              storeMarketplaceConnection.refreshTokenCipher,
              observedRefreshTokenCipher
            )
      )
    );
}

const PERMANENT_REFRESH_ERROR_CODES = new Set([
  "invalid_grant",
  "invalid_client",
  "unauthorized_client",
  "expired_token",
]);

async function releaseRefreshLock(
  db: CommerceDatabase,
  connectionId: string,
  lockUntil: Date
): Promise<void> {
  await db
    .update(storeMarketplaceConnection)
    .set({ refreshLockUntil: null })
    .where(
      and(
        eq(storeMarketplaceConnection.id, connectionId),
        eq(storeMarketplaceConnection.refreshLockUntil, lockUntil)
      )
    );
}

async function waitForRefreshedAccessToken(input: {
  db: CommerceDatabase;
  storeId: string;
  config: ReturnType<typeof marketplaceConfig>;
}): Promise<string | null> {
  const deadline = Date.now() + REFRESH_WAIT_MS;
  for (;;) {
    const current = await getMarketplaceConnection(input.db, input.storeId);
    if (current && current.status !== "active") {
      throw new CommerceError(
        "conflict",
        "Marketplace connection must be reauthorized",
        "marketplace_auth_failed"
      );
    }
    if (
      current?.accessTokenCipher &&
      current.accessExpiresAt &&
      current.accessExpiresAt.getTime() > Date.now()
    ) {
      return await decryptMarketplaceToken(
        input.config.tokenKey,
        current.accessTokenCipher,
        input.config.previousTokenKeys
      );
    }
    if (Date.now() >= deadline) return null;
    await sleep(REFRESH_POLL_MS);
  }
}

async function performAccessTokenRefresh(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
  connection: MarketplaceConnectionRow;
  config: ReturnType<typeof marketplaceConfig>;
}): Promise<string> {
  const now = new Date();
  const lockUntil = new Date(now.getTime() + REFRESH_LOCK_MS);
  const claimed = await input.db
    .update(storeMarketplaceConnection)
    .set({ refreshLockUntil: lockUntil })
    .where(
      and(
        eq(storeMarketplaceConnection.id, input.connection.id),
        sql`(${storeMarketplaceConnection.refreshLockUntil} is null or ${storeMarketplaceConnection.refreshLockUntil} < ${now.getTime()})`
      )
    )
    .returning();
  const fresh = claimed[0];
  if (!fresh) {
    const refreshed = await waitForRefreshedAccessToken(input);
    if (refreshed) return refreshed;
    throw new CommerceError(
      "conflict",
      "Marketplace token refresh is already in progress",
      "marketplace_refresh_in_progress"
    );
  }
  // Re-read under the lock: an earlier request may have rotated the refresh
  // token while this request was waiting for the lock.
  if (fresh.status !== "active") {
    await releaseRefreshLock(input.db, fresh.id, lockUntil);
    throw new CommerceError(
      "conflict",
      "Marketplace connection must be reauthorized",
      "marketplace_auth_failed"
    );
  }
  if (fresh.marketplaceOrigin !== input.config.origin) {
    await releaseRefreshLock(input.db, fresh.id, lockUntil);
    throw new CommerceError(
      "conflict",
      "MARKETPLACE_ORIGIN changed; reconnect this store",
      "marketplace_origin_changed"
    );
  }
  const usedCipher = fresh.refreshTokenCipher;
  if (!usedCipher) {
    const marked = await input.db
      .update(storeMarketplaceConnection)
      .set({
        status: "reauth_required",
        lastError: "Marketplace refresh token is missing",
        accessTokenCipher: null,
        refreshTokenCipher: null,
        accessExpiresAt: null,
        refreshExpiresAt: null,
        refreshLockUntil: null,
      })
      .where(
        and(
          eq(storeMarketplaceConnection.id, fresh.id),
          isNull(storeMarketplaceConnection.refreshTokenCipher)
        )
      )
      .returning({ id: storeMarketplaceConnection.id });
    if (!marked[0]) {
      await releaseRefreshLock(input.db, fresh.id, lockUntil);
    }
    throw new CommerceError(
      "conflict",
      "Marketplace connection must be reauthorized",
      "marketplace_auth_failed"
    );
  }

  try {
    const refreshToken = await decryptMarketplaceToken(
      input.config.tokenKey,
      usedCipher,
      input.config.previousTokenKeys
    );
    const tokens = await marketplaceClient(input.config).refreshToken(
      refreshToken
    );
    if (
      tokens.connection.store_id !== input.storeId ||
      tokens.connection.marketplace_origin !== input.config.origin ||
      tokens.marketplace.origin !== input.config.origin ||
      tokens.connection.id !== fresh.remoteConnectionId
    ) {
      throw new CommerceError(
        "conflict",
        "Marketplace refreshed a token for a different connection",
        "marketplace_token_mismatch"
      );
    }
    const accessExpiresAt = new Date(Date.now() + tokens.expires_in * 1000);
    const nextRefreshCipher = tokens.refresh_token
      ? await encryptMarketplaceToken(input.config.tokenKey, tokens.refresh_token)
      : usedCipher;
    const nextRefreshExpiresAt =
      tokens.refresh_expires_in !== undefined
        ? new Date(Date.now() + tokens.refresh_expires_in * 1000)
        : fresh.refreshExpiresAt;
    const nextScopes = tokens.connection.scopes?.length
      ? tokens.connection.scopes
      : fresh.scopes;
    const updated = await input.db
      .update(storeMarketplaceConnection)
      .set({
        accessTokenCipher: await encryptMarketplaceToken(
          input.config.tokenKey,
          tokens.access_token
        ),
        refreshTokenCipher: nextRefreshCipher,
        accessExpiresAt,
        refreshExpiresAt: nextRefreshExpiresAt,
        refreshLockUntil: null,
        status: "active",
        lastError: null,
        remoteConnectionId: tokens.connection.id,
        scopes: nextScopes,
        telemetryEnabled:
          nextScopes.includes("telemetry:write") && fresh.telemetryEnabled,
      })
      .where(
        and(
          eq(storeMarketplaceConnection.id, fresh.id),
          eq(storeMarketplaceConnection.refreshLockUntil, lockUntil)
        )
      )
      .returning({ id: storeMarketplaceConnection.id });
    if (!updated[0]) {
      // Another refresh won the lock expiry race. Prefer the token it wrote;
      // our rotated token cannot be persisted without overwriting theirs.
      const current = await getMarketplaceConnection(input.db, input.storeId);
      if (current?.accessTokenCipher) {
        return await decryptMarketplaceToken(
          input.config.tokenKey,
          current.accessTokenCipher,
          input.config.previousTokenKeys
        );
      }
      throw new CommerceError(
        "conflict",
        "Marketplace token refresh was superseded; retry the request",
        "marketplace_refresh_superseded"
      );
    }
    return tokens.access_token;
  } catch (error) {
    const permanent =
      isMarketplaceAuthError(error) ||
      (error instanceof MarketplaceApiError &&
        PERMANENT_REFRESH_ERROR_CODES.has(error.code)) ||
      (error instanceof CommerceError &&
        error.code === "marketplace_token_mismatch");
    if (permanent) {
      const marked = await input.db
        .update(storeMarketplaceConnection)
        .set({
          status: "reauth_required",
          lastError:
            error instanceof Error
              ? error.message
              : "Marketplace authorization expired",
          accessTokenCipher: null,
          refreshTokenCipher: null,
          accessExpiresAt: null,
          refreshExpiresAt: null,
          refreshLockUntil: null,
        })
        .where(
          and(
            eq(storeMarketplaceConnection.id, fresh.id),
            eq(storeMarketplaceConnection.refreshTokenCipher, usedCipher)
          )
        )
        .returning({ id: storeMarketplaceConnection.id });
      if (!marked[0]) {
        // A concurrent refresh already stored a newer token; do not clear it.
        await releaseRefreshLock(input.db, fresh.id, lockUntil);
        throw new CommerceError(
          "conflict",
          "Marketplace token refresh was superseded; retry the request",
          "marketplace_refresh_superseded"
        );
      }
      throw new CommerceError(
        "conflict",
        "Marketplace connection must be reauthorized",
        "marketplace_auth_failed"
      );
    }
    await releaseRefreshLock(input.db, fresh.id, lockUntil);
    throw marketplaceError(error);
  }
}

async function refreshAccessToken(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
  connection: MarketplaceConnectionRow;
  config: ReturnType<typeof marketplaceConfig>;
}): Promise<string> {
  const connectionId = input.connection.id;
  const inFlight = refreshInFlight.get(connectionId);
  if (inFlight) return await inFlight;
  const pending = performAccessTokenRefresh(input);
  refreshInFlight.set(connectionId, pending);
  try {
    return await pending;
  } finally {
    if (refreshInFlight.get(connectionId) === pending) {
      refreshInFlight.delete(connectionId);
    }
  }
}

export async function marketplaceConnectionClient(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
}): Promise<{ client: MarketplaceApi; connection: MarketplaceConnectionRow }> {
  const config = marketplaceConfig(input.env);
  let connection = await getMarketplaceConnection(input.db, input.storeId);
  if (!connection) {
    throw new CommerceError(
      "conflict",
      "Connect this store to the marketplace first",
      "marketplace_not_connected"
    );
  }
  if (connection.status === "reauth_required" || connection.status === "revoked") {
    throw new CommerceError(
      "conflict",
      "Marketplace connection must be reauthorized",
      "marketplace_auth_failed"
    );
  }
  if (connection.status !== "active") {
    throw new CommerceError(
      "conflict",
      "Marketplace connection is not active",
      "marketplace_not_connected"
    );
  }
  if (connection.marketplaceOrigin !== config.origin) {
    throw new CommerceError(
      "conflict",
      "MARKETPLACE_ORIGIN changed; reconnect this store",
      "marketplace_origin_changed"
    );
  }

  const now = Date.now();
  const accessValid =
    connection.accessTokenCipher &&
    connection.accessExpiresAt &&
    connection.accessExpiresAt.getTime() > now + ACCESS_REFRESH_WINDOW_MS;
  let accessToken: string;
  if (accessValid) {
    accessToken = await decryptMarketplaceToken(
      config.tokenKey,
      connection.accessTokenCipher!,
      config.previousTokenKeys
    );
  } else {
    accessToken = await refreshAccessToken({
      db: input.db,
      env: input.env,
      storeId: input.storeId,
      connection,
      config,
    });
    connection =
      (await getMarketplaceConnection(input.db, input.storeId)) ?? connection;
  }

  return {
    client: marketplaceClient(config, accessToken),
    connection,
  };
}

export async function updateMarketplaceConnectionSettings(input: {
  db: CommerceDatabase;
  storeId: string;
  telemetryEnabled?: boolean;
  syncIntervalMinutes?: number;
}): Promise<MarketplaceConnectionDTO> {
  const connection = await getMarketplaceConnection(input.db, input.storeId);
  if (!connection) {
    throw new CommerceError(
      "not_found",
      "Marketplace connection not found",
      "marketplace_not_connected"
    );
  }
  if (
    input.telemetryEnabled === true &&
    !connection.scopes.includes("telemetry:write")
  ) {
    throw new CommerceError(
      "not_allowed",
      "Reconnect the marketplace to grant telemetry:write",
      "marketplace_scope_missing"
    );
  }
  const syncIntervalMinutes =
    input.syncIntervalMinutes ?? connection.syncIntervalMinutes;
  if (syncIntervalMinutes < 5 || syncIntervalMinutes > 60) {
    throw new CommerceError(
      "invalid_data",
      "syncIntervalMinutes must be between 5 and 60"
    );
  }
  const rows = await input.db
    .update(storeMarketplaceConnection)
    .set({
      ...(input.telemetryEnabled !== undefined
        ? { telemetryEnabled: input.telemetryEnabled }
        : {}),
      syncIntervalMinutes,
      nextSyncAt: new Date(Date.now() + syncIntervalMinutes * 60_000),
    })
    .where(eq(storeMarketplaceConnection.id, connection.id))
    .returning();
  if (!rows[0]) {
    throw new CommerceError(
      "unexpected_state",
      "Marketplace connection could not be updated"
    );
  }
  return toMarketplaceConnectionDTO(rows[0]);
}

export async function expireMarketplaceAttempts(
  db: CommerceDatabase,
  now = new Date()
): Promise<void> {
  await db
    .update(storeMarketplaceConnectAttempt)
    .set({ status: "expired" })
    .where(
      and(
        inArray(storeMarketplaceConnectAttempt.status, [
          "pending",
          "exchanging",
        ]),
        lt(storeMarketplaceConnectAttempt.expiresAt, now)
      )
    );
}
