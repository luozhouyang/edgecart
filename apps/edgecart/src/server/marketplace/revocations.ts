import { and, eq } from "drizzle-orm";
import { CommerceError, type CommerceDatabase } from "@edgecart/commerce";
import { newId, ID_PREFIX } from "@edgecart/commerce";
import {
  pluginMarketplaceRevocation,
  pluginMarketplaceUpdate,
  storeMarketplaceConnection,
} from "@edgecart/commerce/schema";
import { marketplaceConnectionClient } from "./connection";
import { marketplaceError } from "./errors";


type MarketplaceKernel = NonNullable<Env["PLUGIN_KERNEL"]>;

function kernel(env: Env): MarketplaceKernel {
  const binding = env.PLUGIN_KERNEL;
  if (!binding) {
    throw new CommerceError(
      "not_allowed",
      "Plugin kernel is not configured",
      "plugin_kernel_unavailable"
    );
  }
  return binding;
}

export interface MarketplaceRevocationSyncResult {
  applied: number;
  ignored: number;
  failed: number;
  cursor: number;
}

/**
 * A semantically invalid event (for example a release re-published under a new
 * remote id) is quarantined so it cannot block every later revocation. Missing
 * bindings, configuration, and transient database errors are not poison and
 * must abort the batch so the cursor stays put.
 */
function isPoisonRevocationError(error: unknown): boolean {
  return (
    error instanceof CommerceError &&
    (error.type === "conflict" || error.type === "invalid_data")
  );
}

/**
 * Pulls the signed revocation feed from the connection cursor. A batch is
 * only acknowledged after every event has been handed to the kernel; a
 * failure leaves the cursor untouched so the next tick retries the batch.
 */
export async function syncMarketplaceRevocations(input: {
  db: CommerceDatabase;
  env: Env;
  storeId: string;
}): Promise<MarketplaceRevocationSyncResult> {
  const { client, connection } = await marketplaceConnectionClient(input);
  let batch;
  try {
    batch = await client.getRevocations(connection.revocationCursor, 100, {
      epoch: connection.revocationEpoch,
    });
  } catch (error) {
    throw marketplaceError(error);
  }

  if (batch.epoch < connection.revocationEpoch) {
    // A store replaying an old epoch must never resurrect state superseded by
    // a newer signed revocation feed.
    throw new CommerceError(
      "conflict",
      "Marketplace revocation batch belongs to an older epoch",
      "marketplace_revocation_epoch_mismatch"
    );
  }
  const epochAdvanced = batch.epoch > connection.revocationEpoch;
  const resetFeed = batch.reset || epochAdvanced;
  if (
    (resetFeed && batch.from_cursor !== 0) ||
    (!resetFeed &&
      (batch.from_cursor !== connection.revocationCursor ||
        batch.next_cursor < connection.revocationCursor))
  ) {
    throw new CommerceError(
      "conflict",
      "Marketplace revocation batch cursor does not continue this connection",
      "marketplace_revocation_cursor_mismatch"
    );
  }

  if (resetFeed) {
    // The feed restarted from seq 0. Receipts from every older epoch are
    // obsolete, so clear them and replay the new feed in order; the cursor
    // advances one bounded batch per tick. Release sequence guards are not
    // nulled: the new epoch supersedes them and a delayed old-epoch event must
    // remain ordered behind the release's recorded (epoch, seq).
    // A reset is one epoch transition: receipts and queued updates must
    // disappear together or a crash leaves a partial reset.
    await input.db.batch([
      input.db
        .delete(pluginMarketplaceRevocation)
        .where(
          and(
            eq(pluginMarketplaceRevocation.storeId, input.storeId),
            eq(pluginMarketplaceRevocation.marketplaceOrigin, batch.marketplace)
          )
        ),
      input.db
        .delete(pluginMarketplaceUpdate)
        .where(eq(pluginMarketplaceUpdate.storeId, input.storeId)),
    ] as const);
  }

  let applied = 0;
  let ignored = 0;
  let failed = 0;
  for (const event of batch.events) {
    const existing = await input.db
      .select({
        id: pluginMarketplaceRevocation.id,
        status: pluginMarketplaceRevocation.status,
      })
      .from(pluginMarketplaceRevocation)
      .where(
        and(
          eq(pluginMarketplaceRevocation.storeId, input.storeId),
          eq(pluginMarketplaceRevocation.marketplaceOrigin, batch.marketplace),
          eq(pluginMarketplaceRevocation.epoch, batch.epoch),
          eq(pluginMarketplaceRevocation.seq, event.seq)
        )
      )
      .limit(1);
    if (
      existing[0]?.status === "applied" ||
      existing[0]?.status === "ignored"
    ) {
      // A previous tick applied this event but failed to advance the cursor.
      ignored += 1;
      continue;
    }
    let receiptId = existing[0]?.id;
    if (!receiptId) {
      receiptId = newId(ID_PREFIX.marketplaceRevocation);
      await input.db
        .insert(pluginMarketplaceRevocation)
        .values({
          id: receiptId,
          storeId: input.storeId,
          marketplaceOrigin: batch.marketplace,
          epoch: batch.epoch,
          seq: event.seq,
          remoteReleaseId: event.remote_release_id,
          pluginId: event.plugin_id,
          version: event.version,
          action: event.action,
          reasonCode: event.reason_code ?? null,
          reason: event.reason ?? null,
          effectiveAt: new Date(event.effective_at),
          status: "pending",
        })
        .onConflictDoNothing();
    }

    let release: unknown = null;
    try {
      release = await kernel(input.env).applyMarketplaceRevocation({
        marketplaceOrigin: batch.marketplace,
        epoch: batch.epoch,
        seq: event.seq,
        remoteReleaseId: event.remote_release_id,
        pluginId: event.plugin_id,
        version: event.version,
        action: event.action,
        reasonCode: event.reason_code,
        reason: event.reason,
        effectiveAt: event.effective_at,
      });
    } catch (error) {
      if (!isPoisonRevocationError(error)) throw error;
      failed += 1;
      await input.db
        .update(pluginMarketplaceRevocation)
        .set({ status: "failed", appliedAt: new Date() })
        .where(eq(pluginMarketplaceRevocation.id, receiptId));
      continue;
    }
    if (release) applied += 1;
    else ignored += 1;
    await input.db
      .update(pluginMarketplaceRevocation)
      .set({
        status: release ? "applied" : "ignored",
        appliedAt: new Date(),
      })
      .where(eq(pluginMarketplaceRevocation.id, receiptId));
  }

  await input.db
    .update(storeMarketplaceConnection)
    .set({
      revocationCursor: batch.next_cursor,
      revocationEpoch: batch.epoch,
      lastSyncAt: new Date(),
      lastRevocationSyncAt: new Date(),
      lastError: failed > 0 ? `${failed} revocation event(s) quarantined` : null,
    })
    .where(
      and(
        eq(storeMarketplaceConnection.id, connection.id),
        eq(
          storeMarketplaceConnection.revocationCursor,
          connection.revocationCursor
        ),
        eq(
          storeMarketplaceConnection.revocationEpoch,
          connection.revocationEpoch
        )
      )
    );

  return { applied, ignored, failed, cursor: batch.next_cursor };
}
