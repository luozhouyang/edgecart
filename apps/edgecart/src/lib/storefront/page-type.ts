import type { ThemePageType } from "@edgecart/theme-sdk";

/**
 * Resolves the page type exposed to layout sections from the storefront URL.
 * Route components also pass their own page type to page templates; this is
 * only for the shared layout shell, which spans every storefront route.
 */
export function storefrontPageType(pathname: string): ThemePageType {
  const path = (pathname.split("?")[0] ?? "/").replace(/\/+$/, "") || "/";
  if (path === "/") return "index";
  if (/^\/products\/[^/]+$/.test(path)) return "product";
  if (/^\/collections\/[^/]+$/.test(path)) return "collection";
  if (/^\/categories\/[^/]+$/.test(path)) return "category";
  if (path === "/cart") return "cart";
  if (path === "/checkout" || path.startsWith("/checkout/")) return "cart";
  if (path === "/account" || path.startsWith("/account/")) return "account";
  if (path.startsWith("/order/")) return "order";
  if (path === "/search" || path.startsWith("/search/")) return "search";
  return "index";
}
