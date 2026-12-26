import type { ThemeCache } from "@edgecart/theme-runtime";
import { env as workerEnv } from "cloudflare:workers";

/**
 * Phase 1 theme cache is deliberately a no-op: every lookup misses and every
 * write is discarded, so activation and published settings take effect on the
 * next request. A module-level singleton is used instead of a fresh object (or
 * Map) per call so a future real cache can be introduced without callers
 * noticing a per-request identity change.
 */
const noopThemeCache: ThemeCache = {
  async get() {
    return null;
  },
  async put() {},
  async delete() {},
};

/** Theme package storage. Falls back to the Worker module scope in tests. */
export function themeBucket(env: Env | undefined): R2Bucket | undefined {
  return (env ?? workerEnv).THEMES;
}

/** Phase 1 no-op cache; swap for a `THEME_CACHE` KV binding in phase 2. */
export function themeCache(_env: Env | undefined): ThemeCache {
  return noopThemeCache;
}

const DEV_THEME_PREVIEW_SECRET = "edgecart-theme-preview-development";

export interface ThemePreviewSecretOptions {
  /**
   * Explicitly allow the fixed development secret. Callers in production must
   * never set this; when omitted only the test environment gets the fallback.
   */
  allowDev?: boolean;
}

/**
 * Signing secret for storefront preview tokens. Missing configuration fails
 * closed; deployments must configure `THEME_PREVIEW_SECRET` (for example via
 * `cf workers secrets update THEME_PREVIEW_SECRET --worker edgecart`). Tests
 * opt into the fixed development value with `NODE_ENV=test` or an explicit
 * `allowDev: true`.
 */
export function themePreviewSecret(
  env: Env | undefined,
  options: ThemePreviewSecretOptions = {}
): string {
  const bindings = env ?? workerEnv;
  if (bindings.THEME_PREVIEW_SECRET) {
    return bindings.THEME_PREVIEW_SECRET;
  }
  const nodeEnv = (
    globalThis as {
      process?: { env?: Record<string, string | undefined> };
    }
  ).process?.env?.NODE_ENV;
  const allowDev =
    options.allowDev ?? (nodeEnv === "test" || nodeEnv === "development");
  if (allowDev) {
    return DEV_THEME_PREVIEW_SECRET;
  }
  throw new Error(
    "THEME_PREVIEW_SECRET is required to sign theme previews"
  );
}

/**
 * Returns the typed plugin kernel service binding. `cf workers types` reads the
 * kernel's config together with the app's, so `Env["PLUGIN_KERNEL"]` already
 * exposes the WorkerEntrypoint RPC methods.
 *
 * `app.request()` in tests does not populate `c.env`; the Workers module scope
 * exposes the same bindings there.
 */
export function pluginKernel(
  env: Env | undefined
): Env["PLUGIN_KERNEL"] | undefined {
  return (env ?? workerEnv).PLUGIN_KERNEL;
}

/** Same test fallback for the optional R2 uploads bucket. */
export function uploadsBucket(env: Env | undefined): R2Bucket | undefined {
  return (env ?? workerEnv).UPLOADS;
}
