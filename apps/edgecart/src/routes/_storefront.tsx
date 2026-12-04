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
import { PreviewBanner } from "@/components/storefront/theme/preview-banner";
import { StorefrontPreviewError } from "@/lib/storefront/bootstrap-types";
import { getStorefrontBootstrap } from "@/lib/storefront/bootstrap";
import { ThemeDocument } from "@edgecart/theme-renderer";
import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/_storefront")({
  validateSearch: (search: Record<string, unknown>): { themePreview?: string } => ({
    themePreview:
      typeof search.themePreview === "string" ? search.themePreview : undefined,
  }),
  beforeLoad: async ({ search }) => ({
    storefront: await getStorefrontBootstrap({
      data: { previewToken: search.themePreview },
    }),
  }),
  errorComponent: StorefrontRouteError,
  headers: () => ({ "Cache-Control": "no-store" }),
  head: () => ({ meta: [{ title: "Shop" }] }),
  component: StorefrontLayout,
});

function StorefrontLayout() {
  const { storefront } = Route.useRouteContext();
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

function ThemeAwareShell({
  engineEnabled,
  themeFallback,
}: {
  engineEnabled: boolean;
  themeFallback: boolean;
}) {
  const { theme, registry, preview } = useTheme();
  const storefront = useStorefront();

  if (!engineEnabled) {
    return (
      <>
        <PreviewBanner preview={preview} />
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
    <>
      <PreviewBanner preview={preview} />
      {themeFallback && (
        <div
          role="alert"
          className="border-b border-amber-600/40 bg-amber-500/10 px-4 py-2 text-center text-xs"
        >
          The active theme could not be loaded; showing the built-in theme.
        </div>
      )}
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
    </>
  );
}

function StorefrontRouteError({ error }: { error: unknown }) {
  const preview = error instanceof StorefrontPreviewError;
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="max-w-md rounded-xl border bg-card p-8 text-center">
        <h1 className="text-lg font-semibold">
          {preview ? "Preview unavailable" : "Storefront unavailable"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {preview
            ? error.message
            : "The storefront could not be loaded. Please try again."}
        </p>
        <a
          href="/api/storefront/theme-preview/exit"
          className="mt-4 inline-block text-sm font-medium underline underline-offset-4"
        >
          Exit preview
        </a>
      </div>
    </div>
  );
}
