export const STOREFRONT_THEME_KEY = "storefront-theme";
export const STOREFRONT_THEME_ENDPOINT = "/api/storefront/theme";

/**
 * Builds the storefront theme request URL from a location search string. A
 * `themePreview` query parameter is forwarded so an admin preview resolves the
 * unsigned-in storefront to the requested installation.
 */
export function storefrontThemeUrl(
  search: string | null | undefined
): string {
  if (!search) return STOREFRONT_THEME_ENDPOINT;
  const params = new URLSearchParams(
    search.startsWith("?") ? search.slice(1) : search
  );
  const preview = params.get("themePreview");
  if (!preview) return STOREFRONT_THEME_ENDPOINT;
  return `${STOREFRONT_THEME_ENDPOINT}?themePreview=${encodeURIComponent(
    preview
  )}`;
}

export function currentStorefrontThemeUrl(): string {
  if (typeof window === "undefined") return STOREFRONT_THEME_ENDPOINT;
  return storefrontThemeUrl(window.location.search);
}
