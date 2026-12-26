import { ConsentDialog } from "@/components/admin/themes/theme-consent-dialog";
import { StatusBadge } from "@/components/admin/themes/theme-badges";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  readThemeManifest,
  useActivateTheme,
  useDeactivateTheme,
  usePreviewTheme,
  useUninstallTheme,
  type ThemeInstallation,
  type ThemeRelease,
} from "@/hooks/use-themes";
import { adminErrorMessage } from "@/lib/admin/api";
import { openPreviewPopup } from "@/lib/theme/admin-ui";
import { Link } from "@tanstack/react-router";
import { ImageOff, Loader2 } from "lucide-react";
import { useState } from "react";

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


export function InstalledThemeCard({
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
                <Badge
                  variant="outline"
                  className="h-auto gap-1 rounded-full border-emerald-600/30 bg-emerald-500/10 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200"
                >
                  Active
                </Badge>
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
