export const STOREFRONT_LOCALE_COOKIE = "edgecart_locale";

export function resolveStorefrontLocale(
  supported: readonly string[],
  requested: string | null | undefined
): string | null {
  if (requested && supported.includes(requested)) return requested;
  return supported[0] ?? null;
}

export function readStorefrontLocaleCookie(): string | null {
  if (typeof document === "undefined") return null;
  const prefix = `${STOREFRONT_LOCALE_COOKIE}=`;
  const entry = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  return entry ? decodeURIComponent(entry.slice(prefix.length)) : null;
}

export function writeStorefrontLocaleCookie(locale: string | null): void {
  if (typeof document === "undefined") return;
  if (locale) {
    document.cookie = `${STOREFRONT_LOCALE_COOKIE}=${encodeURIComponent(
      locale
    )}; path=/; max-age=31536000; samesite=lax`;
    return;
  }
  document.cookie = `${STOREFRONT_LOCALE_COOKIE}=; path=/; max-age=0; samesite=lax`;
}
