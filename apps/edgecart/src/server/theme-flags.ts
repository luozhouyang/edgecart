import { env as workerEnv } from "cloudflare:workers";

/**
 * Server-side theme kill switch. `THEME_ENGINE=off` renders the legacy
 * StorefrontShell through SSR; there is no client theme fallback.
 */
export function themeEngineEnabled(environment?: Env): boolean {
  const value = (environment ?? workerEnv).THEME_ENGINE?.trim().toLowerCase();
  return value !== "off";
}
