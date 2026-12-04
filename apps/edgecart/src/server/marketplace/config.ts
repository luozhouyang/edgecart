import { MarketplaceApi } from "@edgecart/marketplace-api";
import { CommerceError } from "@edgecart/commerce";

export interface MarketplaceConfig {
  origin: string;
  trustedKeys: Record<string, string>;
  tokenKey: string;
  previousTokenKeys: string[];
  edgecartVersion: string;
}

function parseOrigin(value: string | undefined): string {
  if (!value) {
    throw new CommerceError(
      "not_allowed",
      "MARKETPLACE_ORIGIN is not configured",
      "marketplace_not_configured"
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new CommerceError(
      "not_allowed",
      "MARKETPLACE_ORIGIN must be a valid URL",
      "marketplace_not_configured"
    );
  }
  const localhost =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(localhost && parsed.protocol === "http:")) {
    throw new CommerceError(
      "not_allowed",
      "MARKETPLACE_ORIGIN must use https (http is allowed for localhost)",
      "marketplace_not_configured"
    );
  }
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new CommerceError(
      "not_allowed",
      "MARKETPLACE_ORIGIN must be a bare origin",
      "marketplace_not_configured"
    );
  }
  return parsed.origin;
}

export function parseTrustedKeys(value: string | undefined): Record<string, string> {
  if (!value || value.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new CommerceError(
      "not_allowed",
      "MARKETPLACE_TRUSTED_KEYS must be a JSON object",
      "marketplace_trust_not_configured"
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CommerceError(
      "not_allowed",
      "MARKETPLACE_TRUSTED_KEYS must be a JSON object",
      "marketplace_trust_not_configured"
    );
  }
  const keys: Record<string, string> = {};
  for (const [kid, key] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof key !== "string" || key.trim().length === 0) {
      throw new CommerceError(
        "not_allowed",
        `MARKETPLACE_TRUSTED_KEYS.${kid} must be a base64 SPKI string`,
        "marketplace_trust_not_configured"
      );
    }
    keys[kid] = key.trim();
  }
  return keys;
}

function isLocalOrigin(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

export function marketplaceConfig(env: Env): MarketplaceConfig {
  let tokenKey = env.MARKETPLACE_TOKEN_KEY;
  if (!tokenKey) {
    // The auth secret is a development convenience only. Deployments must
    // configure a dedicated key so rotating auth sessions cannot make stored
    // marketplace tokens undecryptable.
    if (!isLocalOrigin(env.BETTER_AUTH_URL)) {
      throw new CommerceError(
        "not_allowed",
        "MARKETPLACE_TOKEN_KEY is not configured",
        "marketplace_not_configured"
      );
    }
    tokenKey = env.BETTER_AUTH_SECRET;
  }
  if (!tokenKey) {
    throw new CommerceError(
      "not_allowed",
      "MARKETPLACE_TOKEN_KEY is not configured",
      "marketplace_not_configured"
    );
  }
  return {
    origin: parseOrigin(env.MARKETPLACE_ORIGIN),
    trustedKeys: parseTrustedKeys(env.MARKETPLACE_TRUSTED_KEYS),
    tokenKey,
    previousTokenKeys: (env.MARKETPLACE_TOKEN_KEY_PREVIOUS ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
    edgecartVersion: env.EDGECART_VERSION ?? "0.1.0",
  };
}

export function marketplaceClient(
  config: MarketplaceConfig,
  accessToken?: string | (() => string | null | Promise<string | null>)
): MarketplaceApi {
  return new MarketplaceApi({
    origin: config.origin,
    accessToken,
    trustedKeys: config.trustedKeys,
  });
}
