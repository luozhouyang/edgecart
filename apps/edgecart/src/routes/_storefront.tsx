import { PluginChat } from "@/components/storefront/plugin-slot";
import { StorefrontProvider } from "@/components/storefront/storefront-provider";
import {
  StorefrontRouteError,
  ThemeAwareShell,
} from "@/components/storefront/storefront-shell-parts";
import { ThemeProvider } from "@/components/storefront/theme/theme-provider";
import { getStorefrontBootstrap } from "@/lib/storefront/bootstrap";
import { storefrontResponseHeaders } from "@/lib/storefront/headers";
import { stripThemePreviewParam } from "@/lib/theme/preview-url";
import {
  createFileRoute,
  useRouteContext,
  useSearch,
} from "@tanstack/react-router";
import { useEffect } from "react";

function StorefrontLayout() {
  const { storefront } = useRouteContext({ from: "/_storefront" });
  const { themePreview } = useSearch({ from: "/_storefront" });

  // The token is a short-lived bearer grant. Once bootstrap has validated it
  // and set the HttpOnly cookie, remove it from the visible URL and history.
  useEffect(() => {
    if (!themePreview) return;
    const href = window.location.href;
    const stripped = stripThemePreviewParam(href);
    if (stripped !== href) {
      window.history.replaceState(window.history.state, "", stripped);
    }
  }, [themePreview]);

  return (
    <StorefrontProvider
      initialConfig={storefront.config}
      initialLocale={storefront.locale}
    >
      <ThemeProvider
        initialTheme={storefront.theme}
        preview={storefront.preview}
      >
        <ThemeAwareShell
          engineEnabled={storefront.engineEnabled}
          themeFallback={storefront.themeFallback}
        />
      </ThemeProvider>
      <PluginChat />
    </StorefrontProvider>
  );
}

export const Route = createFileRoute("/_storefront")({
  validateSearch: (search: Record<string, unknown>): { themePreview?: string } => {
    const value =
      typeof search.themePreview === "string"
        ? search.themePreview.trim()
        : "";
    return { themePreview: value || undefined };
  },
  beforeLoad: async ({ search }) => ({
    storefront: await getStorefrontBootstrap({
      data: { previewToken: search.themePreview },
    }),
  }),
  errorComponent: StorefrontRouteError,
  headers: ({ match }) =>
    storefrontResponseHeaders(Boolean(match.search?.themePreview)),
  head: () => ({ meta: [{ title: "Shop" }] }),
  component: StorefrontLayout,
});
