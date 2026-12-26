import { PluginSlot } from "@/components/storefront/plugin-slot";
import { useStorefront } from "@/components/storefront/storefront-provider";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { createSlotRenderer } from "@/components/storefront/theme/plugin-slot-adapter";
import {
  buildThemeContext,
  useTheme,
} from "@/components/storefront/theme/theme-provider";
import { PreviewBanner } from "@/components/storefront/theme/preview-banner";
import {
  StorefrontNotConfiguredError,
  StorefrontPreviewError,
} from "@/lib/storefront/bootstrap-types";
import { storefrontPageType } from "@/lib/storefront/page-type";
import { ThemeDocument } from "@edgecart/theme-renderer";
import { Outlet, useRouterState } from "@tanstack/react-router";

export function ThemeAwareShell({
  engineEnabled,
  themeFallback,
}: {
  engineEnabled: boolean;
  themeFallback: boolean;
}) {
  const { theme, registry, preview } = useTheme();
  const storefront = useStorefront();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const routeParams = useRouterState({
    select: (state) => state.matches[state.matches.length - 1]?.params ?? {},
  });
  const pageType = storefrontPageType(pathname);

  if (!engineEnabled) {
    return (
      <>
        <PreviewBanner preview={preview} />
        {storefront.config.publishableKey ? (
          <StorefrontShell />
        ) : (
          <StorefrontSetupNotice />
        )}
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
        context={buildThemeContext(
          theme,
          storefront,
          pageType,
          routeParams as Record<string, string>,
        )}
        renderSlot={createSlotRenderer()}
        assetUrl={(path) => `${theme.assetBaseUrl}/${path}`}
        themeCssHref={themeCssHref}
      >
        <div className="mx-auto w-full max-w-6xl px-4 py-8">
          {storefront.config.publishableKey ? (
            <Outlet />
          ) : (
            <StorefrontSetupNotice />
          )}
        </div>
      </ThemeDocument>
    </>
  );
}

export function StorefrontSetupNotice() {
  return (
    <div className="mx-auto max-w-md rounded-xl border bg-card p-8 text-center">
      <h1 className="text-lg font-semibold">Storefront setup required</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        No publishable key is available for this store yet. Create one in the
        admin to start selling.
      </p>
      <a
        href="/admin"
        className="mt-4 inline-block text-sm font-medium underline underline-offset-4"
      >
        Open admin
      </a>
    </div>
  );
}

export function StorefrontRouteError({ error }: { error: unknown }) {
  const errorName =
    typeof error === "object" && error !== null && "name" in error
      ? String(error.name)
      : "";
  const errorMessage =
    typeof error === "object" && error !== null && "message" in error
      ? String(error.message)
      : "";
  const preview =
    error instanceof StorefrontPreviewError ||
    errorName === "StorefrontPreviewError";
  const notConfigured =
    error instanceof StorefrontNotConfiguredError ||
    errorName === "StorefrontNotConfiguredError" ||
    errorMessage.includes("does not have an active store");
  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="max-w-md rounded-xl border bg-card p-8 text-center">
        <h1 className="text-lg font-semibold">
          {notConfigured
            ? "Storefront not configured"
            : preview
              ? "Preview unavailable"
              : "Storefront unavailable"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {notConfigured
            ? "This deployment does not have an active store yet. Finish setup in the admin to open the storefront."
            : preview
              ? errorMessage || "Preview link is invalid or expired"
              : "The storefront could not be loaded. Please try again."}
        </p>
        {notConfigured ? (
          <a
            href="/admin"
            className="mt-4 inline-block text-sm font-medium underline underline-offset-4"
          >
            Open admin
          </a>
        ) : preview ? (
          <a
            href="/api/storefront/theme-preview/exit"
            className="mt-4 inline-block text-sm font-medium underline underline-offset-4"
          >
            Exit preview
          </a>
        ) : null}
      </div>
    </div>
  );
}
