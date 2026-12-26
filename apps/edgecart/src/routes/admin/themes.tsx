import { SettingsBackLink } from "@/components/admin/settings-back-link";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  readThemeManifest,
  useActivateTheme,
  useConsentTheme,
  useDeactivateTheme,
  useInstallTheme,
  usePreviewTheme,
  useThemes,
  useUninstallTheme,
  useUploadTheme,
  type ThemeInstallation,
  type ThemeRelease,
  type ThemeBuiltinSummary,
  type UploadThemeResult,
} from "@/hooks/use-themes";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import {
  groupThemeIssues,
  openPreviewPopup,
} from "@/lib/theme/admin-ui";
import type { ThemeValidationReport } from "@edgecart/theme-package";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  CheckCircle2,
  ImageOff,
  Loader2,
  Palette,
  ShieldAlert,
  Store,
  UploadCloud,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

export const Route = createFileRoute("/admin/themes")({
  head: () => ({ meta: [{ title: "Themes — EdgeCart" }] }),
  component: ThemesPage,
});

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
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4" aria-hidden="true" />
          <span>{adminErrorMessage(error)}</span>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-4">
          <div className="h-40 animate-pulse rounded-xl bg-muted" />
          <div className="h-40 animate-pulse rounded-xl bg-muted" />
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

function themeAssetUrl(
  storeId: string,
  releaseId: string,
  assetPath: string
): string {
  const clean = assetPath.replace(/^\/+/, "");
  const encoded = clean
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `/api/themes/${encodeURIComponent(
    releaseId
  )}/assets/${encoded}?storeId=${encodeURIComponent(storeId)}`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB"];
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

function formatDate(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "—";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  return date.toLocaleString();
}

const STATUS_TONES: Record<string, string> = {
  active:
    "border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  installed: "border-border bg-muted text-muted-foreground",
  inactive: "border-border bg-muted text-muted-foreground",
  pending_consent:
    "border-amber-600/30 bg-amber-500/10 text-amber-900 dark:text-amber-200",
  error: "border-destructive/30 bg-destructive/5 text-destructive",
};

function StatusBadge({ status }: { status: string }) {
  const label =
    status === "pending_consent"
      ? "Pending consent"
      : status.replaceAll("_", " ");
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${
        STATUS_TONES[status] ??
        "border-amber-600/30 bg-amber-500/10 text-amber-900 dark:text-amber-200"
      }`}
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}

function CapabilityList({
  items,
  label,
}: {
  items: string[];
  label: string;
}) {
  if (items.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No {label.toLowerCase()} are declared.
      </p>
    );
  }
  return (
    <ul aria-label={label} className="flex flex-wrap gap-1.5">
      {items.map((item) => (
        <li
          key={item}
          className="rounded-full border bg-muted/40 px-2 py-0.5 font-mono text-xs"
        >
          {item}
        </li>
      ))}
    </ul>
  );
}

function InstalledThemeCard({
  storeId,
  installation,
  release,
  active,
}: {
  storeId: string;
  installation: ThemeInstallation;
  release: ThemeRelease | null;
  active: boolean;
}) {
  const manifest = readThemeManifest(release);
  const name = manifest?.name ?? installation.themeId;
  const publisher = manifest?.publisher?.name ?? "Installed package";
  const previewUrl =
    release && manifest?.preview
      ? themeAssetUrl(storeId, release.id, manifest.preview)
      : null;
  const pending = installation.status === "pending_consent";
  const { previewTheme, isPreviewing } = usePreviewTheme();
  const { activateTheme, isActivating } = useActivateTheme();
  const { deactivateTheme, isDeactivating } = useDeactivateTheme();
  const { uninstallTheme, isUninstalling } = useUninstallTheme();
  const [confirm, setConfirm] = useState<
    "activate" | "deactivate" | "uninstall" | null
  >(null);
  const [consentOpen, setConsentOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const busy = isActivating || isDeactivating || isUninstalling;

  async function onPreview() {
    if (isPreviewing) {
      return;
    }
    setActionError(null);
    const popup = openPreviewPopup();
    if (!popup) {
      setActionError("The preview window was blocked by the browser.");
      return;
    }
    try {
      const result = await previewTheme({
        installationId: installation.id,
        mode: "published",
      });
      popup.location.href = result.url;
    } catch (error) {
      popup.close();
      setActionError(adminErrorMessage(error));
    }
  }

  async function runConfirmed(action: "activate" | "deactivate" | "uninstall") {
    if (busy) {
      return;
    }
    setActionError(null);
    try {
      if (action === "activate") {
        await activateTheme(installation.id);
      } else if (action === "deactivate") {
        await deactivateTheme(installation.id);
      } else {
        await uninstallTheme(installation.id);
      }
      setConfirm(null);
    } catch (error) {
      setActionError(adminErrorMessage(error));
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex flex-wrap items-center gap-2">
              {name}
              <StatusBadge status={installation.status} />
              {active && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-600/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                  Active
                </span>
              )}
            </CardTitle>
            <CardDescription>
              {installation.themeId} · v{installation.version} · {publisher}
            </CardDescription>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {previewUrl ? (
          <img
            src={previewUrl}
            alt={`Preview of ${name}`}
            loading="lazy"
            className="aspect-video w-full rounded-lg border object-cover"
          />
        ) : (
          <div className="flex aspect-video w-full items-center justify-center rounded-lg border border-dashed bg-muted/30 text-muted-foreground">
            <span className="flex flex-col items-center gap-1 text-xs">
              <ImageOff className="h-5 w-5" aria-hidden="true" />
              No preview image
            </span>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {pending ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setActionError(null);
                setConsentOpen(true);
              }}
              disabled={!release}
            >
              Review &amp; consent
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onPreview}
                disabled={isPreviewing}
              >
                {isPreviewing && (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                )}
                Preview
              </Button>
              {active ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setActionError(null);
                    setConfirm("deactivate");
                  }}
                  disabled={busy}
                >
                  Deactivate
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setActionError(null);
                    setConfirm("activate");
                  }}
                  disabled={busy}
                >
                  Activate
                </Button>
              )}
            </>
          )}
          <Link
            to="/admin/themes/$installId"
            params={{ installId: installation.id }}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            Details
          </Link>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => {
              setActionError(null);
              setConfirm("uninstall");
            }}
            disabled={busy}
          >
            Uninstall
          </Button>
        </div>

        {confirm === "activate" && (
          <div className="rounded-md border border-amber-600/40 bg-amber-500/10 p-3 text-sm">
            <p>
              Activate {name} v{installation.version}? This replaces the
              current storefront theme.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => runConfirmed("activate")}
                disabled={isActivating}
              >
                {isActivating && (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                )}
                Confirm activate
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirm(null)}
                disabled={isActivating}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        {confirm === "deactivate" && (
          <div className="rounded-md border border-amber-600/40 bg-amber-500/10 p-3 text-sm">
            <p>
              Deactivate {name}? The storefront falls back to the built-in
              theme until another theme is activated.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => runConfirmed("deactivate")}
                disabled={isDeactivating}
              >
                {isDeactivating && (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                )}
                Confirm deactivate
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirm(null)}
                disabled={isDeactivating}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        {confirm === "uninstall" && (
          <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
            <p>
              Uninstall {name}? Its settings and install record are removed.
              This cannot be undone.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => runConfirmed("uninstall")}
                disabled={isUninstalling}
              >
                {isUninstalling && (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                )}
                Confirm uninstall
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirm(null)}
                disabled={isUninstalling}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        {actionError && (
          <p role="alert" className="text-sm text-destructive">
            {actionError}
          </p>
        )}

        {installation.lastError && (
          <p
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            Last error: {installation.lastError}
          </p>
        )}
      </CardContent>

      {consentOpen && release && (
        <ConsentDialog
          release={release}
          installationId={installation.id}
          onClose={() => setConsentOpen(false)}
        />
      )}
    </Card>
  );
}

function BaselineThemeCard({
  builtin,
  activeInstallationId,
}: {
  builtin: ThemeBuiltinSummary | null;
  activeInstallationId: string | null;
}) {
  const name = builtin?.name ?? "EdgeCart Baseline";
  const id = builtin?.id ?? "edgecart.baseline";
  const version = builtin?.version ?? "—";
  const active = activeInstallationId === null;
  const { deactivateTheme, isDeactivating } = useDeactivateTheme();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function useBaseline() {
    if (!activeInstallationId || isDeactivating) {
      return;
    }
    setActionError(null);
    try {
      await deactivateTheme(activeInstallationId);
      setConfirmOpen(false);
    } catch (error) {
      setActionError(adminErrorMessage(error));
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex flex-wrap items-center gap-2">
              {name}
              {active && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-600/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
                  Active
                </span>
              )}
            </CardTitle>
            <CardDescription>
              {id} · v{version} · Built-in
            </CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            variant={active ? "outline" : "default"}
            disabled={active || isDeactivating}
            onClick={() => {
              setActionError(null);
              setConfirmOpen(true);
            }}
          >
            {active ? "In use" : "Use baseline"}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          The built-in EdgeCart theme is always available and is served
          whenever no installed theme is active.
        </p>

        {confirmOpen && !active && (
          <div className="rounded-md border border-amber-600/40 bg-amber-500/10 p-3 text-sm">
            <p>
              Switch the storefront to {name}? The active installed theme is
              deactivated.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={useBaseline}
                disabled={isDeactivating}
              >
                {isDeactivating && (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                )}
                Confirm switch
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmOpen(false)}
                disabled={isDeactivating}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}

        {actionError && (
          <p role="alert" className="text-sm text-destructive">
            {actionError}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function ThemeUploadPanel() {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<UploadThemeResult | null>(null);
  const [consent, setConsent] = useState<{
    installationId: string;
    release: ThemeRelease;
    summary: ThemeValidationReport["summary"] | null;
  } | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const { uploadTheme, isUploading } = useUploadTheme();
  const { installTheme, isInstalling } = useInstallTheme();

  function onFileChange(next: File | null) {
    setFile(next);
    setResult(null);
    setUploadError(null);
    setInstallError(null);
  }

  async function onUpload() {
    if (!file || isUploading) {
      return;
    }
    setUploadError(null);
    setInstallError(null);
    try {
      const next = await uploadTheme(file);
      setResult(next);
    } catch (error) {
      setResult(null);
      setUploadError(adminErrorMessage(error));
    }
  }

  async function onInstall() {
    if (!result?.release || isInstalling) {
      return;
    }
    setInstallError(null);
    try {
      const response = await installTheme(result.release.id);
      setConsent({
        installationId: response.installation.id,
        release: result.release,
        summary: result.report.summary,
      });
    } catch (error) {
      setInstallError(adminErrorMessage(error));
    }
  }

  function finishConsent() {
    setConsent(null);
    setResult(null);
    setFile(null);
    if (inputRef.current) {
      inputRef.current.value = "";
    }
  }

  return (
    <Card>
      <CardContent className="space-y-4 pt-4">
        <div className="space-y-1.5">
          <Label htmlFor={inputId}>Theme package (.zip)</Label>
          <Input
            id={inputId}
            ref={inputRef}
            type="file"
            accept=".zip,application/zip"
            disabled={isUploading || isInstalling}
            onChange={(event) => {
              onFileChange(event.target.files?.[0] ?? null);
            }}
          />
          <p className="text-xs text-muted-foreground">
            The archive must contain a valid theme.json, templates and assets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            onClick={onUpload}
            disabled={!file || isUploading || isInstalling}
          >
            {isUploading ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <UploadCloud aria-hidden="true" />
            )}
            {isUploading ? "Uploading…" : "Upload & validate"}
          </Button>
          {file && (
            <p className="text-xs text-muted-foreground">
              {file.name} · {formatBytes(file.size)}
            </p>
          )}
        </div>

        {uploadError && (
          <p role="alert" className="text-sm text-destructive">
            {uploadError}
          </p>
        )}

        {result && (
          <div className="space-y-3">
            <ValidationReport report={result.report} />

            {result.report.ok && result.release && (
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  onClick={onInstall}
                  disabled={isInstalling}
                >
                  {isInstalling && (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  )}
                  Install {result.release.version}
                </Button>
                {installError && (
                  <p role="alert" className="text-sm text-destructive">
                    {installError}
                  </p>
                )}
              </div>
            )}

            {result.report.ok && !result.release && (
              <p role="alert" className="text-sm text-destructive">
                The package passed validation but no release was returned, so
                it cannot be installed.
              </p>
            )}
          </div>
        )}
      </CardContent>

      {consent && (
        <ConsentDialog
          release={consent.release}
          installationId={consent.installationId}
          summary={consent.summary}
          onClose={finishConsent}
        />
      )}
    </Card>
  );
}

function ValidationReport({ report }: { report: ThemeValidationReport }) {
  const grouped = groupThemeIssues(report.issues);
  const paths = Object.keys(grouped).sort();
  const errorCount = report.issues.filter(
    (issue) => issue.severity === "error"
  ).length;
  const warningCount = report.issues.filter(
    (issue) => issue.severity === "warning"
  ).length;

  return (
    <div
      className={`space-y-3 rounded-lg border p-4 ${
        report.ok
          ? "border-emerald-600/30 bg-emerald-500/5"
          : "border-destructive/30 bg-destructive/5"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        {report.ok ? (
          <CheckCircle2
            className="h-4 w-4 text-emerald-700 dark:text-emerald-300"
            aria-hidden="true"
          />
        ) : (
          <ShieldAlert className="h-4 w-4 text-destructive" aria-hidden="true" />
        )}
        <p className="text-sm font-medium">
          {report.ok ? "Validation passed" : "Validation failed"}
        </p>
        <p className="text-xs text-muted-foreground">
          {errorCount} error{errorCount === 1 ? "" : "s"} · {warningCount}{" "}
          warning{warningCount === 1 ? "" : "s"} · {report.summary.files} files
          · {formatBytes(report.summary.bytes)} · {report.summary.templates}{" "}
          templates · {report.summary.sections} sections ·{" "}
          {report.summary.assets} assets
        </p>
      </div>

      {paths.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No validation issues were reported.
        </p>
      ) : (
        <ul className="space-y-3">
          {paths.map((path) => (
            <li key={path}>
              <p className="font-mono text-xs font-medium">{path}</p>
              <ul className="mt-1 space-y-1">
                {(grouped[path] ?? []).map((issue, index) => (
                  <li
                    key={`${issue.code}-${index}`}
                    className={`text-xs ${
                      issue.severity === "error"
                        ? "text-destructive"
                        : "text-amber-800 dark:text-amber-200"
                    }`}
                  >
                    <span className="font-semibold uppercase">
                      {issue.severity}
                    </span>{" "}
                    <span className="font-mono">{issue.code}</span>{" "}
                    {issue.message}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ConsentDialog({
  release,
  installationId,
  summary,
  onClose,
}: {
  release: ThemeRelease;
  installationId: string;
  summary?: ThemeValidationReport["summary"] | null;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [accepted, setAccepted] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const { consentTheme, isConsenting } = useConsentTheme();
  const manifest = readThemeManifest(release);
  const titleId = useId();
  const descriptionId = useId();
  const consentId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
    }
    return () => {
      if (dialog?.open) {
        dialog.close();
      }
    };
  }, []);

  const capabilities = manifest?.capabilities ?? [];
  const slots = manifest?.slots ?? [];

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accepted || isConsenting) {
      return;
    }
    setFormError(null);
    try {
      await consentTheme(installationId);
      onClose();
    } catch (error) {
      setFormError(adminErrorMessage(error));
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        if (!isConsenting) {
          onClose();
        }
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current && !isConsenting) {
          onClose();
        }
      }}
      className="w-[min(34rem,calc(100vw-2rem))] rounded-xl border bg-background p-0 text-foreground shadow-lg backdrop:bg-black/50"
    >
      <form onSubmit={onSubmit} className="space-y-4 p-6">
        <div className="space-y-1">
          <h2 id={titleId} className="text-lg font-semibold">
            Install {manifest?.name ?? release.themeId}
          </h2>
          <p id={descriptionId} className="text-sm text-muted-foreground">
            Version {release.version} · confirm the theme contract before
            activating it.
          </p>
        </div>

        <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1">
          <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Publisher</dt>
            <dd>{manifest?.publisher?.name ?? "Unknown publisher"}</dd>
            <dt className="text-muted-foreground">Version</dt>
            <dd>{release.version}</dd>
            <dt className="text-muted-foreground">Runtime</dt>
            <dd>{manifest?.runtime ?? "unknown"}</dd>
            <dt className="text-muted-foreground">License</dt>
            <dd>{manifest?.license ?? "Not declared"}</dd>
            <dt className="text-muted-foreground">Theme id</dt>
            <dd className="font-mono text-xs">{release.themeId}</dd>
          </dl>

          {summary ? (
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Package
              </h3>
              <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-xs">
                <dt className="text-muted-foreground">Files</dt>
                <dd>{summary.files}</dd>
                <dt className="text-muted-foreground">Size</dt>
                <dd>{formatBytes(summary.bytes)}</dd>
                <dt className="text-muted-foreground">Templates</dt>
                <dd>{summary.templates}</dd>
                <dt className="text-muted-foreground">Sections</dt>
                <dd>{summary.sections}</dd>
                <dt className="text-muted-foreground">Assets</dt>
                <dd>{summary.assets}</dd>
              </dl>
            </section>
          ) : null}

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Hashes
            </h3>
            <dl className="space-y-1 text-xs">
              <div>
                <dt className="text-muted-foreground">Trust hash</dt>
                <dd className="font-mono break-all">{release.trustHash}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Manifest hash</dt>
                <dd className="font-mono break-all">{release.manifestHash}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Bundle hash</dt>
                <dd className="font-mono break-all">{release.bundleHash}</dd>
              </div>
            </dl>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Capabilities
            </h3>
            <CapabilityList items={capabilities} label="Capabilities" />
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Slots
            </h3>
            <CapabilityList items={slots} label="Slots" />
          </section>

          {!manifest && (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              This release has an invalid manifest. Consent cannot be recorded
              until the package is fixed.
            </p>
          )}
        </div>

        <label htmlFor={consentId} className="flex items-start gap-2 text-sm">
          <input
            id={consentId}
            type="checkbox"
            checked={accepted}
            onChange={(event) => {
              setAccepted(event.target.checked);
              setFormError(null);
            }}
            disabled={isConsenting}
            className="mt-0.5 h-4 w-4 rounded border-input accent-foreground"
          />
          <span>
            I understand this theme &mdash; and any installed plugins it
            renders &mdash; will run on this storefront.
          </span>
        </label>

        {formError && (
          <p role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isConsenting}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={!accepted || isConsenting || !manifest}>
            {isConsenting && (
              <Loader2 className="animate-spin" aria-hidden="true" />
            )}
            {isConsenting ? "Recording…" : "Accept & install"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
