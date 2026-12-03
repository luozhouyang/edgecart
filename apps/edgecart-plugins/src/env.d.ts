/**
 * Secret bindings that `wrangler types` cannot infer from `wrangler.jsonc`.
 * Infrastructure bindings (DB, R2, Worker Loader, vars) come from the
 * generated `worker-configuration.d.ts`.
 */
interface PluginKernelSecretBindings {
  TOKEN_SECRET: string;
  /** Optional dedicated key; falls back to TOKEN_SECRET with HKDF separation. */
  PLUGIN_ENCRYPTION_KEY?: string;
  /** Comma-separated prior keys used to decrypt during a rotation. */
  PLUGIN_ENCRYPTION_KEY_PREVIOUS?: string;
}

declare namespace Cloudflare {
  interface Env extends PluginKernelSecretBindings {}
}
interface Env extends PluginKernelSecretBindings {}
