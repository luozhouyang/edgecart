import { and, asc, eq, isNull, lte, or } from "drizzle-orm";
import type { CommerceDatabase } from "@edgecart/commerce";
import { storeMarketplaceConnection } from "@edgecart/commerce/schema";
import { checkMarketplaceUpdates } from "./installs";
import { syncMarketplaceRevocations } from "./revocations";
import { markMarketplaceReauthRequired } from "./connection";
import { isMarketplaceAuthError, marketplaceError } from "./errors";

export interface MarketplaceSyncSummary {
  stores: number;
  updated: number;
  revoked: number;
  failed: number;
}

/**
 * Polls due store connections. Failures are isolated per store: one broken
 * connection must not stop updates/revocations for the rest.
 */
export async function syncMarketplaceConnections(input: {
  db: CommerceDatabase;
  env: Env;
  now?: Date;
  limit?: number;
}): Promise<MarketplaceSyncSummary> {
  const now = input.now ?? new Date();
  const limit = Math.min(Math.max(input.limit ?? 5, 1), 20);
  const due = await input.db
    .select()
    .from(storeMarketplaceConnection)
    .where(
      and(
        eq(storeMarketplaceConnection.status, "active"),
        or(
          isNull(storeMarketplaceConnection.nextSyncAt),
          lte(storeMarketplaceConnection.nextSyncAt, now)
        )
      )
    )
    .orderBy(asc(storeMarketplaceConnection.nextSyncAt))
    .limit(limit);

  let updated = 0;
  let revoked = 0;
  let failed = 0;
  let claimedStores = 0;
  for (const connection of due) {
    // Claim the store for this tick so an overlapping cron/manual sync cannot
    // process the same connection twice. The lease is short; a crashed tick
    // simply becomes due again.
    const leaseUntil = new Date(now.getTime() + 2 * 60_000);
    const claimed = await input.db
      .update(storeMarketplaceConnection)
      .set({ nextSyncAt: leaseUntil })
      .where(
        and(
          eq(storeMarketplaceConnection.id, connection.id),
          or(
            isNull(storeMarketplaceConnection.nextSyncAt),
            lte(storeMarketplaceConnection.nextSyncAt, now)
          )
        )
      )
      .returning({ id: storeMarketplaceConnection.id });
    if (!claimed[0]) continue;
    claimedStores += 1;
    let firstError: unknown = null;
    try {
      const updates = await checkMarketplaceUpdates({
        db: input.db,
        env: input.env,
        storeId: connection.storeId,
      });
      updated += updates.length;
    } catch (error) {
      firstError = error;
    }
    try {
      const revocations = await syncMarketplaceRevocations({
        db: input.db,
        env: input.env,
        storeId: connection.storeId,
      });
      revoked += revocations.applied;
    } catch (error) {
      if (firstError === null) firstError = error;
    }

    const nextSyncAt = new Date(
      now.getTime() + connection.syncIntervalMinutes * 60_000
    );
    if (firstError !== null) {
      failed += 1;
      if (isMarketplaceAuthError(firstError)) {
        await markMarketplaceReauthRequired(
          input.db,
          connection.id,
          connection.refreshTokenCipher,
          firstError
        );
      } else {
        const mapped = marketplaceError(firstError);
        await input.db
          .update(storeMarketplaceConnection)
          .set({
            lastError: mapped.message,
            nextSyncAt,
          })
          .where(eq(storeMarketplaceConnection.id, connection.id));
      }
      continue;
    }
    await input.db
      .update(storeMarketplaceConnection)
      .set({
        lastSyncAt: now,
        nextSyncAt,
        lastError: null,
      })
      .where(eq(storeMarketplaceConnection.id, connection.id));
  }
  return { stores: claimedStores, updated, revoked, failed };
}
