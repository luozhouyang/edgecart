export const THEME_SCHEMA_VERSION = 1 as const;
export const THEME_KIND = "theme" as const;
export const THEME_RUNTIMES = ["declarative", "sandboxed"] as const;
export type ThemeRuntime = (typeof THEME_RUNTIMES)[number];

export const THEME_PAGE_TYPES = [
  "index",
  "product",
  "collection",
  "category",
  "cart",
  "search",
  "404",
  "account",
  "order",
] as const;
export type ThemePageType = (typeof THEME_PAGE_TYPES)[number];

export const THEME_LAYOUT_TEMPLATE = "layout" as const;
export type ThemeTemplateKey =
  | ThemePageType
  | typeof THEME_LAYOUT_TEMPLATE;

export const THEME_CAPABILITIES = [
  "catalog:read",
  "cart:read",
  "checkout:read",
  "network:request",
] as const;
export type ThemeCapability = (typeof THEME_CAPABILITIES)[number];

export const EDGECART_VERSION = "0.1.0";
