export function storefrontResponseHeaders(
  preview: boolean
): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    ...(preview ? { "X-Robots-Tag": "noindex" } : {}),
  };
}
