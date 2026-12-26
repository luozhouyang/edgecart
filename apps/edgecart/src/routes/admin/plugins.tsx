import { CatalogCard } from "@/components/admin/plugins/catalog-card";
import { ConsentDialog } from "@/components/admin/plugins/plugin-consent-dialog";
import { InstalledPluginCard } from "@/components/admin/plugins/installed-plugin-card";
import { Alert } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { usePluginCatalog } from "@/hooks/use-plugins";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type { PluginReleaseDTO } from "@edgecart/contract";
import { createFileRoute } from "@tanstack/react-router";
import { Puzzle, ShieldAlert, Store } from "lucide-react";
import { useState } from "react";

function PluginsPage() {
  const { currentStore } = useCurrentStore();
  const { releases, installations, error, isLoading } = usePluginCatalog();
  const [consentRelease, setConsentRelease] = useState<PluginReleaseDTO | null>(
    null
  );

  if (!currentStore) {
    return (
      <div className="flex flex-col items-center gap-2 p-16 text-muted-foreground">
        <Store className="h-8 w-8" aria-hidden="true" />
        <p className="text-sm">
          Select a store to install and manage its plugins.
        </p>
      </div>
    );
  }

  const releasesById = new Map(
    releases.map((release) => [release.id, release])
  );
  const installedPluginIds = new Set(
    installations.map((installation) => installation.pluginId)
  );
  const catalogReleases = releases.filter(
    (release) => !installedPluginIds.has(release.pluginId)
  );

  return (
    <div className="mx-auto max-w-5xl space-y-10 p-8">
      <header className="flex items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <Puzzle className="h-6 w-6" aria-hidden="true" />
            Plugins
          </h1>
          <p className="text-sm text-muted-foreground">
            Install, configure and troubleshoot plugins for{" "}
            {currentStore.name}.
          </p>
        </div>
      </header>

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
          <section
            aria-labelledby="installed-plugins-heading"
            className="space-y-4"
          >
            <div>
              <h2
                id="installed-plugins-heading"
                className="text-lg font-semibold"
              >
                Installed plugins
              </h2>
              <p className="text-sm text-muted-foreground">
                {installations.length === 0
                  ? "Nothing is installed for this store yet."
                  : `${installations.length} installed for this store.`}
              </p>
            </div>

            {installations.length === 0 ? (
              <div className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
                Install a plugin from the catalog below to get started.
              </div>
            ) : (
              <div className="space-y-4">
                {installations.map((installation) => (
                  <InstalledPluginCard
                    key={installation.id}
                    installation={installation}
                    release={releasesById.get(installation.releaseId) ?? null}
                  />
                ))}
              </div>
            )}
          </section>

          <section
            aria-labelledby="plugin-catalog-heading"
            className="space-y-4"
          >
            <div>
              <h2
                id="plugin-catalog-heading"
                className="text-lg font-semibold"
              >
                Catalog
              </h2>
              <p className="text-sm text-muted-foreground">
                Releases that are not installed for this store.
              </p>
            </div>

            {catalogReleases.length === 0 ? (
              <div className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
                No releases are available. Every catalog plugin is already
                installed.
              </div>
            ) : (
              <div className="grid gap-4">
                {catalogReleases.map((release) => (
                  <CatalogCard
                    key={release.id}
                    release={release}
                    onInstall={() => setConsentRelease(release)}
                  />
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {consentRelease && (
        <ConsentDialog
          release={consentRelease}
          onClose={() => setConsentRelease(null)}
        />
      )}
    </div>
  );
}

export const Route = createFileRoute("/admin/plugins")({
  head: () => ({ meta: [{ title: "Plugins — EdgeCart" }] }),
  component: PluginsPage,
});
