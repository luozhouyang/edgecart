import { and, eq, sql } from "drizzle-orm";
import type { CommerceDatabase } from "../db";
import { CommerceError } from "./errors";
import { appliedRowCount } from "./rows";
import { pluginStoreLock } from "../schemas/plugin";

const LOCK_LEASE_MS = 60_000;
const LOCK_RENEW_MS = 20_000;
const LOCK_RETRY_MS = 25;
const LOCK_MAX_ATTEMPTS = 200;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

/**
 * Serializes capacity-sensitive control-plane work for one store.
 *
 * D1 has no interactive transaction that can hold a read across an HTTP
 * round trip, so the lease lives in a row: acquiring is an atomic upsert that
 * only wins when no unexpired holder exists. Every install/upgrade/enable and
 * release-reinstate path for a store takes the same lock before counting
 * active plugins, which closes the check-then-insert race. A crashed holder is
 * recovered when its lease expires.
 *
 * The lease is renewed while the callback runs. Reinstate can hold locks
 * across many stores and take longer than one lease; without renewal another
 * request could acquire the expired lease mid-check and both would mutate
 * capacity. Release remains token-scoped, so a lease that was lost is never
 * deleted by the old holder.
 */
export async function withPluginStoreLock<T>(
  db: CommerceDatabase,
  storeId: string,
  fn: () => Promise<T>
): Promise<T> {
  const token = crypto.randomUUID();

  for (let attempt = 0; attempt < LOCK_MAX_ATTEMPTS; attempt += 1) {
    const now = Date.now();
    const result = await db.run(sql`
      insert into plugin_store_lock (store_id, token, expires_at)
      values (${storeId}, ${token}, ${now + LOCK_LEASE_MS})
      on conflict(store_id) do update
        set token = excluded.token, expires_at = excluded.expires_at
        where plugin_store_lock.expires_at <= ${now}
    `);
    if (appliedRowCount(result) === 1) {
      const stop = new AbortController();
      const heartbeat = (async () => {
        while (!stop.signal.aborted) {
          await sleep(LOCK_RENEW_MS, stop.signal);
          if (stop.signal.aborted) return;
          try {
            const renewed = await db
              .update(pluginStoreLock)
              .set({ expiresAt: new Date(Date.now() + LOCK_LEASE_MS) })
              .where(
                and(
                  eq(pluginStoreLock.storeId, storeId),
                  eq(pluginStoreLock.token, token)
                )
              )
              .run();
            if (appliedRowCount(renewed) !== 1) {
              console.error(
                `Lost plugin store lock for ${storeId}; another holder may have taken over`
              );
              return;
            }
          } catch (error) {
            // A transient renewal failure is retried on the next interval;
            // the lease still has two renewal windows of slack.
            console.error("Failed to renew plugin store lock", error);
          }
        }
      })();
      try {
        return await fn();
      } finally {
        stop.abort();
        await heartbeat;
        try {
          await db
            .delete(pluginStoreLock)
            .where(
              and(
                eq(pluginStoreLock.storeId, storeId),
                eq(pluginStoreLock.token, token)
              )
            )
            .run();
        } catch (error) {
          // The lease expires on its own; never turn a successful operation
          // into an error because lock cleanup failed.
          console.error("Failed to release plugin store lock", error);
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
  }

  throw new CommerceError(
    "conflict",
    "Plugin control-plane operation is busy; retry shortly",
    "plugin_store_busy"
  );
}
