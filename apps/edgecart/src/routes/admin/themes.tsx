import { BaselineThemeCard } from "@/components/admin/themes/baseline-theme-card";
import { InstalledThemeCard } from "@/components/admin/themes/installed-theme-card";
import { ThemeUploadPanel } from "@/components/admin/themes/theme-upload-panel";
import { SettingsBackLink } from "@/components/admin/settings-back-link";
import { Alert } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { useThemes } from "@/hooks/use-themes";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import { createFileRoute } from "@tanstack/react-router";
import { Palette, ShieldAlert, Store } from "lucide-react";

function ThemesPage() {
  const { currentStore } = useCurrentStore();
  const {
    builtin,
    releases,
    installations,
    activeInstallationId,
    error,
    isLoading,
  } = useThemes();

  if (!currentStore) {
    return (
      <div className="mx-auto max-w-5xl space-y-4 p-8">
        <SettingsBackLink />
        <div className="flex flex-col items-center gap-2 p-16 text-muted-foreground">
          <Store className="h-8 w-8" aria-hidden="true" />
          <p className="text-sm">Select a store to manage its theme.</p>
        </div>
      </div>
    );
  }

  const releasesById = new Map(
    releases.map((release) => [release.id, release])
  );

  return (
    <div className="mx-auto max-w-5xl space-y-10 p-8">
      <div className="space-y-3">
        <SettingsBackLink />
        <header className="flex items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold">
              <Palette className="h-6 w-6" aria-hidden="true" />
              Themes
            </h1>
            <p className="text-sm text-muted-foreground">
              Install, preview and customize themes for {currentStore.name}.
            </p>
          </div>
        </header>
      </div>

      {error && (
        <Alert variant="destructive">
          <ShieldAlert className="mt-0.5 h-4 w-4" aria-hidden="true" />
          <span>{adminErrorMessage(error)}</span>
        </Alert>
      )}

      {isLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-40 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
        </div>
      ) : (
        <>
          <section aria-labelledby="installed-themes-heading" className="space-y-4">
            <div>
              <h2 id="installed-themes-heading" className="text-lg font-semibold">
                Installed themes
              </h2>
              <p className="text-sm text-muted-foreground">
                {installations.length === 0
                  ? "No third-party themes are installed for this store."
                  : `${installations.length} installed for this store.`}
              </p>
            </div>

            {installations.length === 0 ? (
              <div className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
                Upload a theme below to install one.
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {installations.map((installation) => (
                  <InstalledThemeCard
                    key={installation.id}
                    storeId={currentStore.id}
                    installation={installation}
                    release={releasesById.get(installation.releaseId) ?? null}
                    active={activeInstallationId === installation.id}
                  />
                ))}
              </div>
            )}
          </section>

          <section aria-labelledby="baseline-theme-heading" className="space-y-4">
            <div>
              <h2 id="baseline-theme-heading" className="text-lg font-semibold">
                Built-in theme
              </h2>
              <p className="text-sm text-muted-foreground">
                The stock theme used whenever no installed theme is active.
              </p>
            </div>
            <BaselineThemeCard
              builtin={builtin}
              activeInstallationId={activeInstallationId}
            />
          </section>

          <section aria-labelledby="upload-theme-heading" className="space-y-4">
            <div>
              <h2 id="upload-theme-heading" className="text-lg font-semibold">
                Upload a theme
              </h2>
              <p className="text-sm text-muted-foreground">
                Upload a validated .zip theme package. Nothing is installed
                until you review the validation report and confirm consent.
              </p>
            </div>
            <ThemeUploadPanel />
          </section>
        </>
      )}
    </div>
  );
}

export const Route = createFileRoute("/admin/themes")({
  head: () => ({ meta: [{ title: "Themes — EdgeCart" }] }),
  component: ThemesPage,
});
