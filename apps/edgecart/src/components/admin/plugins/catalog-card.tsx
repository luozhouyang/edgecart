import { CapabilityList } from "@/components/admin/plugins/plugin-status";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { pluginInstallBlockReason, readPluginManifest } from "@/hooks/use-plugins";
import type { PluginReleaseDTO } from "@edgecart/contract";

export function CatalogCard({
  release,
  onInstall,
}: {
  release: PluginReleaseDTO;
  onInstall: () => void;
}) {
  const manifest = readPluginManifest(release);
  const name = manifest?.name ?? release.pluginId;
  const publisher =
    manifest?.publisher?.name ?? release.publisherId ?? "Unknown publisher";
  const blockReason = pluginInstallBlockReason(release, manifest);
  const allowedHosts = manifest?.allowedHosts ?? [];

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle>{name}</CardTitle>
            <CardDescription>
              {release.pluginId} · v{release.version} · {publisher}
              {release.source === "marketplace" ? " · Marketplace" : ""}
            </CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={onInstall}
            disabled={blockReason !== null}
          >
            Install
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {manifest?.description && (
          <p className="text-sm text-muted-foreground">
            {manifest.description}
          </p>
        )}

        <div className="space-y-1.5">
          <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            Capabilities
          </h3>
          <CapabilityList capabilities={manifest?.capabilities ?? []} />
        </div>

        {allowedHosts.length > 0 && (
          <div className="space-y-1.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Allowed hosts
            </h3>
            <p className="font-mono text-xs break-all">
              {allowedHosts.join(", ")}
            </p>
          </div>
        )}

        {blockReason && (
          <p
            role="note"
            className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
          >
            {blockReason}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
