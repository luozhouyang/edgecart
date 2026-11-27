import { env } from "cloudflare:workers";

/**
 * Browser origins allowed to call the API with credentials and to complete
 * Better Auth flows.
 *
 * A self-hosted deployment runs on its own domain, so the list is read from
 * `TRUSTED_ORIGINS` (comma separated). The defaults only cover local
 * development and the upstream demo deployment.
 */
const DEFAULT_TRUSTED_ORIGINS = [
  "http://localhost:3000",
  "https://edgecart.uagents.app",
];

export function trustedOrigins(): string[] {
  const configured = env.TRUSTED_ORIGINS?.split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  return configured && configured.length > 0
    ? configured
    : DEFAULT_TRUSTED_ORIGINS;
}
