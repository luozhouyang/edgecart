import { baselineTheme } from "@/lib/theme/baseline-manifest";
import {
  baselineSettings,
  baselineTemplates,
} from "@/lib/theme/baseline-templates";
import {
  currentStorefrontThemeUrl,
  STOREFRONT_THEME_KEY,
} from "@/lib/theme/theme-request";
import type { StorefrontConfig } from "@/lib/storefront/api";
import type { ThemePageType } from "@edgecart/theme-sdk";
import type { ThemePageContext } from "@edgecart/theme-renderer";
import type { ActiveTheme } from "@edgecart/theme-runtime";
import { createContext, useContext, type ReactNode } from "react";
import useSWR from "swr";
import { baselineRegistry } from "./registry";

interface ThemeContextValue {
  theme: ActiveTheme;
  registry: typeof baselineRegistry;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error("useTheme must be used inside ThemeProvider");
  return value;
}

/**
 * Assembles the renderer's page context from the active theme and the
 * storefront bootstrap data. Kept as a plain function so the layout and each
 * page can share it without coupling ThemeProvider to StorefrontProvider.
 */
export function buildThemeContext(
  theme: ActiveTheme,
  storefront: {
    config: StorefrontConfig;
    locale: string | null;
    currencyCode: string;
  },
  pageType: ThemePageType,
  params: Record<string, string> = {}
): ThemePageContext {
  return {
    store: {
      id: storefront.config.store.id,
      name: storefront.config.store.name,
      logoUrl: storefront.config.store.logoUrl,
      description: storefront.config.store.description,
    },
    pageType,
    locale: storefront.locale,
    currencyCode: storefront.currencyCode,
    route: { params },
    theme: {
      id: theme.themeId,
      version: theme.version,
      settings: theme.settings,
      assetBaseUrl: theme.assetBaseUrl,
    },
  };
}

export const baselineActiveTheme: ActiveTheme = {
  source: "builtin",
  installationId: null,
  releaseId: null,
  themeId: baselineTheme.id,
  version: baselineTheme.version,
  manifest: baselineTheme,
  settings: baselineSettings,
  templates: baselineTemplates,
  assetBaseUrl: "",
};

function isActiveTheme(value: unknown): value is ActiveTheme {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.themeId === "string" &&
    typeof record.version === "string" &&
    typeof record.manifest === "object" &&
    record.manifest !== null &&
    typeof record.templates === "object" &&
    record.templates !== null &&
    typeof record.assetBaseUrl === "string"
  );
}

async function fetchActiveTheme(): Promise<ActiveTheme> {
  const response = await fetch(currentStorefrontThemeUrl(), {
    credentials: "include",
    headers: { Accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`Theme request failed (${response.status})`);
  }
  return (await response.json()) as ActiveTheme;
}

/**
 * Resolves the server-selected theme for the storefront. The baseline theme is
 * used for the first paint and whenever the request fails, so the storefront
 * remains usable even if theme resolution is unavailable.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const { data } = useSWR<ActiveTheme>(
    typeof window === "undefined" ? null : STOREFRONT_THEME_KEY,
    fetchActiveTheme,
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  const theme = isActiveTheme(data) ? data : baselineActiveTheme;

  return (
    <ThemeContext.Provider value={{ theme, registry: baselineRegistry }}>
      {children}
    </ThemeContext.Provider>
  );
}
