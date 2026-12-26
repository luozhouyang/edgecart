import { InvocationLog } from "@/components/admin/plugins/invocation-log";
import { PluginSettings } from "@/components/admin/plugins/plugin-settings";
import {
  CapabilityList,
  StatusBadge,
} from "@/components/admin/plugins/plugin-status";
import { PluginBlocks, readPluginAdmin } from "@/components/admin/plugin-blocks";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  readPluginManifest,
  useSetPluginEnabled,
  useUninstallPlugin,
} from "@/hooks/use-plugins";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  PluginInstallationDTO,
  PluginReleaseDTO,
} from "@edgecart/contract";
import { ChevronDown, Loader2 } from "lucide-react";
import { useState } from "react";

export function InstalledPluginCard({
  installation,
  release,
}: {
  installation: PluginInstallationDTO;
  release: PluginReleaseDTO | null;
}) {
  const manifest = readPluginManifest(release);
  const admin = readPluginAdmin(manifest);
  const name = manifest?.name ?? installation.pluginId;
  const active = installation.status === "active";
  const showAdminUi =
    installation.grantedCapabilities.includes("admin:ui");
  const consolePages = admin.config?.pages ?? [];
  const releaseUsable =
    release !== null &&
    release.reviewStatus === "approved" &&
    !release.yankedAt &&
    !release.marketplaceRevokedAt;
  const showConsole =
    active && showAdminUi && releaseUsable && consolePages.length > 0;
  const settingsSchema = admin.config?.settings ?? [];
  const showSettings =
    consolePages.length === 0 &&
    settingsSchema.length > 0 &&
    installation.grantedCapabilities.includes("settings");
  const { setEnabled, isToggling } = useSetPluginEnabled();
  const { uninstall, isUninstalling } = useUninstallPlugin();
  const [showInvocations, setShowInvocations] = useState(false);
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function toggleEnabled() {
    if (isToggling) {
      return;
    }
    setActionError(null);
    try {
      await setEnabled({
        installationId: installation.id,
        enabled: !active,
      });
    } catch (error) {
      setActionError(adminErrorMessage(error));
    }
  }

  async function confirmUninstallAction() {
    if (isUninstalling) {
      return;
    }
    setActionError(null);
    try {
      await uninstall(installation.id);
      setConfirmUninstall(false);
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
            </CardTitle>
            <CardDescription>
              {installation.pluginId} · v{installation.version}
              {release?.source === "marketplace" ? " · Marketplace" : ""}
              {manifest?.publisher?.name
                ? ` · ${manifest.publisher.name}`
                : release?.publisherId
                  ? ` · ${release.publisherId}`
                  : ""}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {showConsole && (
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  window.location.assign(
                    `/admin/plugins/${encodeURIComponent(installation.id)}/${encodeURIComponent(consolePages[0].path)}`
                  );
                }}
              >
                Open console
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={toggleEnabled}
              disabled={isToggling || isUninstalling}
            >
              {isToggling && (
                <Loader2 className="animate-spin" aria-hidden="true" />
              )}
              {active ? "Disable" : "Enable"}
            </Button>
            {!confirmUninstall && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => {
                  setActionError(null);
                  setConfirmUninstall(true);
                }}
                disabled={isToggling || isUninstalling}
              >
                Uninstall
              </Button>
            )}
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {(release?.marketplaceRevokedAt || release?.yankSource === "marketplace") && (
          <p
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            This release was revoked by the marketplace and no longer runs.
            Uninstall it or wait for a replacement release.
          </p>
        )}
        {manifest?.description && (
          <p className="text-sm text-muted-foreground">{manifest.description}</p>
        )}

        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Granted capabilities
          </h3>
          <CapabilityList
            capabilities={installation.grantedCapabilities}
            label="Granted capabilities"
          />
        </div>

        {installation.lastError && (
          <p
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            Last error: {installation.lastError}
          </p>
        )}

        {admin.error && (
          <p
            role="alert"
            className="rounded-md border border-amber-600/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
          >
            This plugin&apos;s admin configuration is invalid:{" "}
            {admin.error.message}
          </p>
        )}

        {confirmUninstall && (
          <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3">
            <p className="text-sm text-destructive">
              Uninstall {name}? The plugin stops running for this store.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={confirmUninstallAction}
                disabled={isUninstalling}
              >
                {isUninstalling && (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                )}
                {isUninstalling ? "Uninstalling…" : "Confirm uninstall"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmUninstall(false)}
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

        {showAdminUi &&
          admin.config &&
          admin.config.blocks.length > 0 && (
          <Collapsible className="rounded-md border p-3">
            <CollapsibleTrigger className="flex w-full cursor-pointer items-center text-left text-sm font-medium select-none">
              Plugin interface
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-3">
              <PluginBlocks blocks={admin.config.blocks} />
            </CollapsibleContent>
          </Collapsible>
        )}

        {release ? (
          showSettings ? (
            <Collapsible className="rounded-md border p-3">
              <CollapsibleTrigger className="flex w-full cursor-pointer items-center text-left text-sm font-medium select-none">
                Settings
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-3">
                <PluginSettings
                  installation={installation}
                  schema={settingsSchema}
                />
              </CollapsibleContent>
            </Collapsible>
          ) : consolePages.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              Settings are managed from the plugin console.
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              This plugin does not declare editable settings.
            </p>
          )
        ) : (
          <p className="text-xs text-muted-foreground">
            Release metadata is unavailable, so settings cannot be edited.
          </p>
        )}

        <div>
          <Button
            type="button"
            variant="link"
            size="sm"
            aria-expanded={showInvocations}
            onClick={() => setShowInvocations((current) => !current)}
            className="gap-1 px-0 text-sm font-medium text-foreground underline-offset-4"
          >
            <ChevronDown
              aria-hidden="true"
              className={`h-4 w-4 transition-transform ${
                showInvocations ? "rotate-180" : ""
              }`}
            />
            {showInvocations ? "Hide invocation log" : "Show invocation log"}
          </Button>
          {showInvocations && <InvocationLog installId={installation.id} />}
        </div>
      </CardContent>
    </Card>
  );
}
