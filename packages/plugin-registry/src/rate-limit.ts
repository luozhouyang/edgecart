export interface PluginRateLimitOptions {
  limit: number;
  windowMs: number;
  nowMs?: number;
}

export interface PluginRateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

/**
 * Fixed-window rate limiter for the public publisher API.
 *
 * The upsert is one statement with `RETURNING`, so concurrent requests share
 * the same counter without a read-modify-write race. The bucket is a hash
 * supplied by the caller; raw IPs/API keys never enter D1.
 */
export async function enforcePluginRateLimit(
  db: D1Database,
  bucket: string,
  options: PluginRateLimitOptions
): Promise<PluginRateLimitResult> {
  if (!Number.isInteger(options.limit) || options.limit < 1) {
    throw new Error("RATE_LIMIT_INVALID");
  }
  if (!Number.isInteger(options.windowMs) || options.windowMs < 1_000) {
    throw new Error("RATE_LIMIT_INVALID");
  }
  const nowMs = options.nowMs ?? Date.now();
  const windowStart = Math.floor(nowMs / options.windowMs) * options.windowMs;
  const row = await db
    .prepare(
      `insert into plugin_rate_limit (bucket, window_start, count)
       values (?, ?, 1)
       on conflict(bucket) do update set
         count = case
           when plugin_rate_limit.window_start = excluded.window_start
             then plugin_rate_limit.count + 1
           else 1
         end,
         window_start = excluded.window_start
       returning count, window_start`
    )
    .bind(bucket, windowStart)
    .first<{ count: number; window_start: number }>();
  if (!row) {
    throw new Error("RATE_LIMIT_FAILED");
  }
  const resetAt = Number(row.window_start) + options.windowMs;
  return {
    allowed: Number(row.count) <= options.limit,
    remaining: Math.max(options.limit - Number(row.count), 0),
    resetAt,
    retryAfterSeconds: Math.max(1, Math.ceil((resetAt - nowMs) / 1_000)),
  };
}
