import type { StorefrontConfig } from "@/lib/storefront/api";
import type { StorefrontPreview } from "@/lib/storefront/bootstrap-types";
import type { ThemePageContext } from "@edgecart/theme-renderer";
import type { ThemePageType } from "@edgecart/theme-sdk";
import type { ActiveTheme } from "@edgecart/theme-runtime";
import { createContext, useContext, type ReactNode } from "react";
import { baselineRegistry } from "./registry";

interface ThemeContextValue {
  theme: ActiveTheme;
  registry: typeof baselineRegistry;
  preview: StorefrontPreview | null;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error("useTheme must be used inside ThemeProvider");
  return value;
}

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

export function ThemeProvider({
  initialTheme,
  preview,
  children,
}: {
  initialTheme: ActiveTheme;
  preview: StorefrontPreview | null;
  children: ReactNode;
}) {
  return (
    <ThemeContext.Provider
      value={{ theme: initialTheme, registry: baselineRegistry, preview }}
    >
      {children}
    </ThemeContext.Provider>
  );
}
