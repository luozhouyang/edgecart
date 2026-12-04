import { PluginChat, PluginSlot } from "@/components/storefront/plugin-slot";
import {
  StorefrontProvider,
  useStorefront,
} from "@/components/storefront/storefront-provider";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  ThemeProvider,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { themeEngineEnabled } from "@/lib/theme/flags";
import { ThemeDocument } from "@edgecart/theme-renderer";
import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/_storefront")({
  head: () => ({ meta: [{ title: "Shop" }] }),
  component: StorefrontLayout,
});

function StorefrontLayout() {
  return (
    <StorefrontProvider>
      <ThemeProvider>
        <ThemeAwareShell />
      </ThemeProvider>
      <PluginChat />
    </StorefrontProvider>
  );
}

function ThemeAwareShell() {
  const { theme, registry } = useTheme();
  const storefront = useStorefront();

  if (!themeEngineEnabled()) {
    return (
      <>
        <StorefrontShell />
        <PluginSlot
          slot="storefront.footer"
          className="mx-auto w-full max-w-6xl space-y-4 px-4 py-6"
        />
      </>
    );
  }

  const layout = theme.templates.layout ?? null;
  const themeCssHref = theme.assetBaseUrl
    ? `${theme.assetBaseUrl}/${theme.manifest.assets.css}`
    : null;

  return (
    <ThemeDocument
      manifest={theme.manifest}
      settings={theme.settings}
      layout={layout}
      registry={registry}
      context={buildThemeContext(theme, storefront, "index")}
      renderSlot={createSlotRenderer()}
      assetUrl={(path) => `${theme.assetBaseUrl}/${path}`}
      themeCssHref={themeCssHref}
    >
      <div className="mx-auto w-full max-w-6xl px-4 py-8">
        <Outlet />
      </div>
    </ThemeDocument>
  );
}
