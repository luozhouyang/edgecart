const ABSOLUTE_URL = /^[a-z][a-z\d+.-]*:\/\//i;

/**
 * Removes the bearer preview token from a URL without dropping other search
 * parameters or the fragment. Accepts absolute and root-relative URLs.
 */
export function stripThemePreviewParam(href: string): string {
  const absolute = ABSOLUTE_URL.test(href);
  const url = new URL(href, "http://edgecart.local");
  if (!url.searchParams.has("themePreview")) return href;
  url.searchParams.delete("themePreview");
  return absolute
    ? url.toString()
    : `${url.pathname}${url.search}${url.hash}`;
}
