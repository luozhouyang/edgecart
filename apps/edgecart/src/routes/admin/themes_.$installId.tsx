import { BackLink, PreviewButton } from "@/components/admin/themes/theme-detail-header";
import { OverviewCard } from "@/components/admin/themes/theme-overview-card";
import { ThemeDangerZone } from "@/components/admin/themes/theme-danger-zone";
import { ThemeSettingsForm } from "@/components/admin/themes/theme-settings-form";
import { ThemeTemplatesSection } from "@/components/admin/themes/theme-templates-section";
import { ThemeVersionsSection } from "@/components/admin/themes/theme-versions-section";
import { Alert } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { readThemeManifest, useThemes } from "@/hooks/use-themes";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import {
  themeCompatibilityWarnings,
  themeEditorKey,
} from "@/lib/theme/admin-ui";
import { createFileRoute, useParams } from "@tanstack/react-router";
import { Palette, ShieldAlert, Store } from "lucide-react";

function ThemeDetailPage() {
  const { installId } = useParams({ strict: false }) as { installId: string };
  const { currentStore } = useCurrentStore();
  const {
    releases,
    installations,
    activeInstallationId,
    error,
    isLoading,
  } = useThemes();

  if (!currentStore) {
    return (
      <div className="flex flex-col items-center gap-2 p-16 text-muted-foreground">
        <Store className="h-8 w-8" aria-hidden="true" />
        <p className="text-sm">Select a store to manage its theme.</p>
      </div>
    );
  }

  const installation =
    installations.find((entry) => entry.id === installId) ?? null;

  if (isLoading) {
    return (
      <div className="mx-auto max-w-5xl space-y-4 p-8">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-48 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    );
  }

  if (!installation) {
    return (
      <div className="mx-auto max-w-5xl space-y-4 p-8">
        <BackLink />
        <div className="rounded-lg border border-dashed px-4 py-12 text-center text-sm text-muted-foreground">
          {error
            ? adminErrorMessage(error)
            : "This theme installation no longer exists."}
        </div>
      </div>
    );
  }

  const release =
    releases.find((entry) => entry.id === installation.releaseId) ?? null;
  const manifest = readThemeManifest(release);
  const active = activeInstallationId === installation.id;

  return (
    <div className="mx-auto max-w-5xl space-y-8 p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <BackLink />
        <PreviewButton installation={installation} />
      </div>

      <header className="space-y-1">
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <Palette className="h-6 w-6" aria-hidden="true" />
          {manifest?.name ?? installation.themeId}
        </h1>
        <p className="text-sm text-muted-foreground">
          {installation.themeId} · v{installation.version}
          {manifest?.publisher?.name
            ? ` · ${manifest.publisher.name}`
            : ""}
        </p>
      </header>

      {error && (
        <Alert variant="destructive">
          <ShieldAlert className="mt-0.5 h-4 w-4" aria-hidden="true" />
          <span>{adminErrorMessage(error)}</span>
        </Alert>
      )}

      <OverviewCard
        installation={installation}
        release={release}
        manifest={manifest}
        active={active}
      />

      {themeCompatibilityWarnings(manifest).map((warning) => (
        <div
          key={warning}
          role="status"
          className="flex items-start gap-2 rounded-lg border border-amber-600/40 bg-amber-500/10 px-4 py-3 text-sm"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4" aria-hidden="true" />
          <span>{warning}</span>
        </div>
      ))}

      <section aria-labelledby="theme-settings-heading" className="space-y-3">
        <div>
          <h2 id="theme-settings-heading" className="text-lg font-semibold">
            Settings
          </h2>
          <p className="text-sm text-muted-foreground">
            Save a draft to keep changes private, or publish to update the
            storefront immediately.
          </p>
        </div>
        {manifest ? (
          <ThemeSettingsForm
            installation={installation}
            manifest={manifest}
          />
        ) : (
          <div className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
            The current release manifest is unavailable, so settings cannot be
            edited.
          </div>
        )}
      </section>

      <section aria-labelledby="theme-templates-heading" className="space-y-3">
        <div>
          <h2 id="theme-templates-heading" className="text-lg font-semibold">
            Templates
          </h2>
          <p className="text-sm text-muted-foreground">
            Save a template draft to preview it privately, publish it to update
            the storefront, or discard drafts to return to the published values.
          </p>
        </div>
        <ThemeTemplatesSection
          key={themeEditorKey(installation)}
          installation={installation}
          release={release}
        />
      </section>

      <section aria-labelledby="theme-versions-heading" className="space-y-3">
        <div>
          <h2 id="theme-versions-heading" className="text-lg font-semibold">
            Versions
          </h2>
          <p className="text-sm text-muted-foreground">
            Upgrade to another release of this theme or roll back to the
            previous one.
          </p>
        </div>
        <ThemeVersionsSection installation={installation} releases={releases} />
      </section>

      <section aria-labelledby="theme-danger-heading" className="space-y-3">
        <div>
          <h2 id="theme-danger-heading" className="text-lg font-semibold">
            Danger zone
          </h2>
          <p className="text-sm text-muted-foreground">
            Deactivate or remove this theme from the store.
          </p>
        </div>
        <ThemeDangerZone installation={installation} active={active} />
      </section>
    </div>
  );
}

export const Route = createFileRoute("/admin/themes_/$installId")({
  head: () => ({ meta: [{ title: "Theme — EdgeCart" }] }),
  component: ThemeDetailPage,
});
