import { and, count, eq, gt, inArray, isNotNull, ne } from "drizzle-orm";
import { CommerceError, type CommerceDatabase } from "@edgecart/commerce";
import {
  pluginConsent,
  pluginInstallation,
  pluginMarketplaceRevocation,
  pluginMarketplaceUpdate,
  pluginRelease,
  pluginStoreLock,
  storeMarketplaceConnectAttempt,
  storeMarketplaceConnection,
} from "@edgecart/commerce/schema";
import { marketplaceConfig } from "./config";
import { getMarketplaceConnection } from "./connection";

const RESET_CONFIRMATION = "reset-marketplace";
// D1 allows at most 100 bound parameters per statement. Keep one slot spare
// for the surrounding predicate.
const MAX_BOUND_IDS = 90;
const SYNC_LEASE_SLACK_MS = 30_000;

export interface MarketplaceResetResult {
  removedOrigins: string[];
  removedReleases: number;
  removedInstallations: number;
  removedReceipts: number;
  removedUpdates: number;
  removedConnections: number;
  removedAttempts: number;
}

function assertConfirmation(confirm: string): void {
  if (confirm !== RESET_CONFIRMATION) {
    throw new CommerceError(
      "invalid_data",
      `Type ${RESET_CONFIRMATION} to confirm the marketplace reset`,
      "marketplace_reset_confirmation_required"
    );
  }
}

function chunk<T>(values: T[], size = MAX_BOUND_IDS): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

async function assertResetIdle(
  db: CommerceDatabase,
  origins: string[],
  now: Date
): Promise<void> {
  const [pendingReceipt] = await db
    .select({ id: pluginMarketplaceRevocation.id })
    .from(pluginMarketplaceRevocation)
    .where(
      and(
        inArray(pluginMarketplaceRevocation.marketplaceOrigin, origins),
        eq(pluginMarketplaceRevocation.status, "pending")
      )
    )
    .limit(1);
  if (pendingReceipt) {
    throw new CommerceError(
      "conflict",
      "A marketplace revocation replay is in progress; retry the reset after it finishes",
      "marketplace_reset_in_progress"
    );
  }

  const [lockedConnection] = await db
    .select({ id: storeMarketplaceConnection.id })
    .from(storeMarketplaceConnection)
    .where(
      and(
        inArray(storeMarketplaceConnection.marketplaceOrigin, origins),
        isNotNull(storeMarketplaceConnection.refreshLockUntil),
        gt(storeMarketplaceConnection.refreshLockUntil, now)
      )
    )
    .limit(1);
  if (lockedConnection) {
    throw new CommerceError(
      "conflict",
      "A marketplace token refresh is in progress; retry the reset after it finishes",
      "marketplace_reset_in_progress"
    );
  }

  const [pendingAttempt] = await db
    .select({ id: storeMarketplaceConnectAttempt.id })
    .from(storeMarketplaceConnectAttempt)
    .where(
      and(
        inArray(storeMarketplaceConnectAttempt.marketplaceOrigin, origins),
        inArray(storeMarketplaceConnectAttempt.status, [
          "pending",
          "exchanging",
        ])
      )
    )
    .limit(1);
  if (pendingAttempt) {
    throw new CommerceError(
      "conflict",
      "A marketplace connection is being authorized; cancel it before resetting",
      "marketplace_reset_in_progress"
    );
  }

  // `nextSyncAt` doubles as the per-tick sync lease. A claimed tick parks it a
  // couple of minutes ahead, well short of the configured interval, so treat
  // that window as a replay/update check in progress.
  const syncing = await db
    .select({
      nextSyncAt: storeMarketplaceConnection.nextSyncAt,
      syncIntervalMinutes: storeMarketplaceConnection.syncIntervalMinutes,
    })
    .from(storeMarketplaceConnection)
    .where(
      and(
        inArray(storeMarketplaceConnection.marketplaceOrigin, origins),
        eq(storeMarketplaceConnection.status, "active"),
        isNotNull(storeMarketplaceConnection.nextSyncAt)
      )
    );
  for (const connection of syncing) {
    if (!connection.nextSyncAt) continue;
    const remaining = connection.nextSyncAt.getTime() - now.getTime();
    if (
      remaining > 0 &&
      remaining <
        connection.syncIntervalMinutes * 60_000 - SYNC_LEASE_SLACK_MS
    ) {
      throw new CommerceError(
        "conflict",
        "A marketplace sync is in progress; retry the reset after it finishes",
        "marketplace_reset_in_progress"
      );
    }
  }
}

/**
 * Removes every trace of an obsolete marketplace origin from this instance.
 *
 * The origin is instance-global, so this is deliberately not store-scoped:
 * leaving another store's releases behind would keep the origin swap blocked
 * for everyone. Releases, installations, receipts, updates, connections and
 * attempts are removed; bundle objects are immutable orphans and may be
 * garbage-collected separately.
 */
export async function resetMarketplaceOrigin(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
  confirm: string;
}): Promise<MarketplaceResetResult> {
  assertConfirmation(input.confirm);
  const config = marketplaceConfig(input.env);
  const now = new Date();
  const connection = await getMarketplaceConnection(input.db, input.storeId);

  const releaseOrigins = await input.db
    .selectDistinct({ origin: pluginRelease.marketplaceOrigin })
    .from(pluginRelease)
    .where(
      and(
        eq(pluginRelease.source, "marketplace"),
        isNotNull(pluginRelease.marketplaceOrigin),
        ne(pluginRelease.marketplaceOrigin, config.origin)
      )
    );
  const origins = [
    ...new Set([
      ...(connection && connection.marketplaceOrigin !== config.origin
        ? [connection.marketplaceOrigin]
        : []),
      ...releaseOrigins.flatMap((row) =>
        row.origin === null ? [] : [row.origin]
      ),
    ]),
  ].sort();

  if (origins.length === 0) {
    throw new CommerceError(
      "conflict",
      "This instance has no marketplace data from an older origin to reset",
      "marketplace_reset_not_needed"
    );
  }

  const releases = await input.db
    .select({
      id: pluginRelease.id,
      pluginId: pluginRelease.pluginId,
    })
    .from(pluginRelease)
    .where(
      and(
        eq(pluginRelease.source, "marketplace"),
        inArray(pluginRelease.marketplaceOrigin, origins)
      )
    );
  const releaseIds = releases.map((row) => row.id);
  const pluginIds = [...new Set(releases.map((row) => row.pluginId))];

  const installationIds: string[] = [];
  for (const ids of chunk(releaseIds)) {
    const rows = await input.db
      .select({ id: pluginInstallation.id })
      .from(pluginInstallation)
      .where(inArray(pluginInstallation.releaseId, ids));
    installationIds.push(...rows.map((row) => row.id));
  }

  const lockedStores: string[] = [];
  for (const ids of chunk(installationIds)) {
    const rows = await input.db
      .select({ storeId: pluginInstallation.storeId })
      .from(pluginInstallation)
      .where(inArray(pluginInstallation.id, ids));
    lockedStores.push(...rows.map((row) => row.storeId));
  }
  const distinctStores = [...new Set(lockedStores)];
  for (const stores of chunk(distinctStores, 50)) {
    const [lock] = await input.db
      .select({ storeId: pluginStoreLock.storeId })
      .from(pluginStoreLock)
      .where(inArray(pluginStoreLock.storeId, stores))
      .limit(1);
    if (lock) {
      throw new CommerceError(
        "conflict",
        "A marketplace install or update is in progress; retry the reset after it finishes",
        "marketplace_reset_in_progress"
      );
    }
  }

  await assertResetIdle(input.db, origins, now);

  const [receiptCount] = await input.db
    .select({ value: count() })
    .from(pluginMarketplaceRevocation)
    .where(
      inArray(pluginMarketplaceRevocation.marketplaceOrigin, origins)
    );
  const [updateCount] =
    pluginIds.length === 0
      ? [{ value: 0 }]
      : await input.db
          .select({ value: count() })
          .from(pluginMarketplaceUpdate)
          .where(inArray(pluginMarketplaceUpdate.pluginId, pluginIds));
  const [connectionCount] = await input.db
    .select({ value: count() })
    .from(storeMarketplaceConnection)
    .where(inArray(storeMarketplaceConnection.marketplaceOrigin, origins));
  const [attemptCount] = await input.db
    .select({ value: count() })
    .from(storeMarketplaceConnectAttempt)
    .where(inArray(storeMarketplaceConnectAttempt.marketplaceOrigin, origins));

  // Delete dependants before releases. Each statement stays within D1's
  // bound-parameter limit; chunks of statements use `db.batch`, which is
  // transactional, so a partial reset only happens between deterministic
  // chunks on a very large instance and can be retried idempotently.
  const statements: unknown[] = [];
  for (const ids of chunk(installationIds)) {
    statements.push(
      input.db
        .delete(pluginInstallation)
        .where(inArray(pluginInstallation.id, ids))
    );
  }
  for (const ids of chunk(releaseIds)) {
    statements.push(
      input.db.delete(pluginConsent).where(inArray(pluginConsent.releaseId, ids))
    );
  }
  for (const ids of chunk(pluginIds)) {
    statements.push(
      input.db
        .delete(pluginMarketplaceUpdate)
        .where(inArray(pluginMarketplaceUpdate.pluginId, ids))
    );
  }
  for (const ids of chunk(origins)) {
    statements.push(
      input.db
        .delete(pluginMarketplaceRevocation)
        .where(inArray(pluginMarketplaceRevocation.marketplaceOrigin, ids))
    );
  }
  for (const ids of chunk(releaseIds)) {
    statements.push(
      input.db.delete(pluginRelease).where(inArray(pluginRelease.id, ids))
    );
  }
  for (const ids of chunk(origins)) {
    statements.push(
      input.db
        .delete(storeMarketplaceConnection)
        .where(inArray(storeMarketplaceConnection.marketplaceOrigin, ids))
    );
  }
  for (const ids of chunk(origins)) {
    statements.push(
      input.db
        .delete(storeMarketplaceConnectAttempt)
        .where(inArray(storeMarketplaceConnectAttempt.marketplaceOrigin, ids))
    );
  }
  for (const batch of chunk(statements, 50)) {
    await input.db.batch(batch as never);
  }

  return {
    removedOrigins: origins,
    removedReleases: releaseIds.length,
    removedInstallations: installationIds.length,
    removedReceipts: Number(receiptCount?.value ?? 0),
    removedUpdates: Number(updateCount?.value ?? 0),
    removedConnections: Number(connectionCount?.value ?? 0),
    removedAttempts: Number(attemptCount?.value ?? 0),
  };
}
