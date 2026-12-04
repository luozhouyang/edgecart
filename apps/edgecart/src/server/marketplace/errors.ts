import { CommerceError } from "@edgecart/commerce";
import { MarketplaceApiError } from "@edgecart/marketplace-api";

/**
 * Maps marketplace transport/auth failures onto the app's stable error model.
 * Marketplace 401s are not the store admin's session failing; they mean the
 * store connection must be reauthorized.
 */
export function marketplaceError(error: unknown): CommerceError {
  if (error instanceof MarketplaceApiError) {
    if (error.status === 401 || error.code === "marketplace_auth_required") {
      return new CommerceError(
        "conflict",
        "Marketplace authorization expired; reconnect the store",
        "marketplace_auth_failed"
      );
    }
    if (
      error.status === 0 ||
      error.status >= 500 ||
      error.code === "marketplace_unavailable" ||
      error.code === "marketplace_timeout"
    ) {
      return new CommerceError(
        "upstream_error",
        error.message || "Marketplace is unavailable",
        "marketplace_unavailable"
      );
    }
    if (error.status === 409) {
      return new CommerceError("conflict", error.message, error.code);
    }
    if (error.status === 400 || error.status === 403 || error.status === 404) {
      return new CommerceError("invalid_data", error.message, error.code);
    }
    return new CommerceError("conflict", error.message, error.code);
  }
  if (error instanceof CommerceError) return error;
  return new CommerceError(
    "upstream_error",
    error instanceof Error ? error.message : "Marketplace request failed",
    "marketplace_unavailable"
  );
}

export function isMarketplaceAuthError(error: unknown): boolean {
  if (
    error instanceof MarketplaceApiError &&
    (error.status === 401 || error.code === "marketplace_auth_required")
  ) {
    return true;
  }
  // `marketplaceError` translates marketplace 401s before the sync loop sees
  // them; keep the reauth transition working for the translated error too.
  return (
    error instanceof CommerceError && error.code === "marketplace_auth_failed"
  );
}
