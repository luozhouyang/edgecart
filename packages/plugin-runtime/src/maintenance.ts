import { and, asc, inArray, lt } from "drizzle-orm";
import {
  appliedRowCount,
  pluginAuditLog,
  pluginInvocation,
  pluginRateLimit,
  type CommerceDatabase,
} from "@edgecart/commerce-core";

export const PLUGIN_INVOCATION_RETENTION_DAYS = 90;
export const PLUGIN_AUDIT_RETENTION_DAYS = 180;
export const PLUGIN_RATE_LIMIT_RETENTION_DAYS = 1;
export const PLUGIN_HISTORY_PURGE_MAX_ROWS = 500;
const BATCH_SIZE = 100;

export interface PluginPurgeResult {
  deleted: number;
  batches: number;
}

async function purgeRows(
  db: CommerceDatabase,
  table: typeof pluginInvocation | typeof pluginAuditLog,
  cutoff: Date,
  maxRows: number
): Promise<PluginPurgeResult> {
  let deleted = 0;
  let batches = 0;
  while (deleted < maxRows) {
    const batchLimit = Math.min(BATCH_SIZE, maxRows - deleted);
    const rows = await db
      .select({ id: table.id })
      .from(table)
      .where(lt(table.createdAt, cutoff))
      .orderBy(asc(table.createdAt))
      .limit(batchLimit);
    if (rows.length === 0) break;
    const result = await db
      .delete(table)
      .where(
        inArray(
          table.id,
          rows.map((row) => row.id)
        )
      )
      .run();
    const changes = appliedRowCount(result);
    batches += 1;
    deleted += changes;
    if (rows.length < batchLimit || changes === 0) break;
  }
  return { deleted, batches };
}

/** Removes aged invocation history; pending rows do not exist in this table. */
export async function purgePluginInvocations(
  db: CommerceDatabase,
  options: { olderThanDays?: number; limit?: number; nowMs?: number } = {}
): Promise<PluginPurgeResult & { older_than_days: number }> {
  const olderThanDays = Math.max(
    options.olderThanDays ?? PLUGIN_INVOCATION_RETENTION_DAYS,
    1
  );
  const maxRows = Math.min(
    Math.max(options.limit ?? PLUGIN_HISTORY_PURGE_MAX_ROWS, 1),
    PLUGIN_HISTORY_PURGE_MAX_ROWS
  );
  const cutoff = new Date(
    (options.nowMs ?? Date.now()) - olderThanDays * 24 * 60 * 60 * 1000
  );
  return {
    ...(await purgeRows(db, pluginInvocation, cutoff, maxRows)),
    older_than_days: olderThanDays,
  };
}

/** Removes aged control-plane audit rows. */
export async function purgePluginAuditLog(
  db: CommerceDatabase,
  options: { olderThanDays?: number; limit?: number; nowMs?: number } = {}
): Promise<PluginPurgeResult & { older_than_days: number }> {
  const olderThanDays = Math.max(
    options.olderThanDays ?? PLUGIN_AUDIT_RETENTION_DAYS,
    1
  );
  const maxRows = Math.min(
    Math.max(options.limit ?? PLUGIN_HISTORY_PURGE_MAX_ROWS, 1),
    PLUGIN_HISTORY_PURGE_MAX_ROWS
  );
  const cutoff = new Date(
    (options.nowMs ?? Date.now()) - olderThanDays * 24 * 60 * 60 * 1000
  );
  return {
    ...(await purgeRows(db, pluginAuditLog, cutoff, maxRows)),
    older_than_days: olderThanDays,
  };
}

/** Removes expired fixed-window rate-limit buckets. */
export async function purgePluginRateLimits(
  db: CommerceDatabase,
  options: { olderThanDays?: number; limit?: number; nowMs?: number } = {}
): Promise<PluginPurgeResult & { older_than_days: number }> {
  const olderThanDays = Math.max(
    options.olderThanDays ?? PLUGIN_RATE_LIMIT_RETENTION_DAYS,
    1
  );
  const maxRows = Math.min(
    Math.max(options.limit ?? PLUGIN_HISTORY_PURGE_MAX_ROWS, 1),
    PLUGIN_HISTORY_PURGE_MAX_ROWS
  );
  const cutoff = (options.nowMs ?? Date.now()) - olderThanDays * 24 * 60 * 60 * 1000;
  let deleted = 0;
  let batches = 0;
  while (deleted < maxRows) {
    const batchLimit = Math.min(BATCH_SIZE, maxRows - deleted);
    const rows = await db
      .select({ bucket: pluginRateLimit.bucket })
      .from(pluginRateLimit)
      .where(lt(pluginRateLimit.windowStart, cutoff))
      .limit(batchLimit);
    if (rows.length === 0) break;
    const result = await db
      .delete(pluginRateLimit)
      .where(
        inArray(
          pluginRateLimit.bucket,
          rows.map((row) => row.bucket)
        )
      )
      .run();
    const changes = appliedRowCount(result);
    batches += 1;
    deleted += changes;
    if (rows.length < batchLimit || changes === 0) break;
  }
  return { deleted, batches, older_than_days: olderThanDays };
}

/** Runs every plugin-history retention task for scheduled maintenance. */
export async function purgePluginHistory(
  db: CommerceDatabase
): Promise<{
  invocations: PluginPurgeResult;
  audit: PluginPurgeResult;
  rate_limits: PluginPurgeResult;
}> {
  const invocations = await purgePluginInvocations(db);
  const audit = await purgePluginAuditLog(db);
  const rateLimits = await purgePluginRateLimits(db);
  return { invocations, audit, rate_limits: rateLimits };
}
