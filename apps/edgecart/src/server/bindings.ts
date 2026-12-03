import { env as workerEnv } from "cloudflare:workers";

/**
 * Returns the typed plugin kernel service binding. `wrangler types` reads the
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
