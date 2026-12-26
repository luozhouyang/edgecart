import {
  PluginBlocks,
  readPluginAdmin,
} from "@/components/admin/plugin-blocks";
import { readPluginManifest, usePluginCatalog } from "@/hooks/use-plugins";
import { adminErrorMessage } from "@/lib/admin/api";
import type { Block } from "@edgecart/plugin-blocks";

/**
 * Declarative panels contributed by installed plugins. Each manifest is
 * parsed independently so one malformed plugin cannot take down the order
 * page or hide the panels of other plugins.
 */
export function OrderPluginPanels() {
  const { releases, installations, error, isLoading } = usePluginCatalog();

  if (isLoading) {
    return null;
  }

  if (error) {
    return (
      <p
        role="alert"
        className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
      >
        Plugin panels could not be loaded: {adminErrorMessage(error)}
      </p>
    );
  }

  const releasesById = new Map(
    releases.map((release) => [release.id, release])
  );
  const panels: {
    installationId: string;
    name: string;
    version: string;
    blocks: Block[];
  }[] = [];
  const warnings: { installationId: string; name: string; message: string }[] =
    [];

  for (const installation of installations) {
    if (installation.status !== "active") {
      continue;
    }
    if (!installation.grantedCapabilities.includes("admin:ui")) {
      continue;
    }
    const release = releasesById.get(installation.releaseId);
    if (!release) {
      continue;
    }
    const manifest = readPluginManifest(release);
    const name = manifest?.name ?? installation.pluginId;
    const admin = readPluginAdmin(manifest);
    if (admin.error) {
      warnings.push({
        installationId: installation.id,
        name,
        message: admin.error.message,
      });
      continue;
    }
    const orderPanel = admin.config?.orderPanel ?? [];
    if (orderPanel.length > 0) {
      panels.push({
        installationId: installation.id,
        name,
        version: installation.version,
        blocks: orderPanel,
      });
    }
  }

  if (panels.length === 0 && warnings.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby="plugin-panels-heading" className="space-y-4">
      <h2 id="plugin-panels-heading" className="text-lg font-semibold">
        Plugin panels
      </h2>

      {warnings.map((warning) => (
        <p
          key={warning.installationId}
          role="alert"
          className="rounded-lg border border-amber-600/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200"
        >
          {warning.name} could not render its order panel: {warning.message}
        </p>
      ))}

      {panels.map((panel) => (
        <div key={panel.installationId} className="rounded-lg border">
          <h3 className="border-b bg-muted/40 px-4 py-2.5 text-sm font-semibold">
            {panel.name} · v{panel.version}
          </h3>
          <div className="p-4">
            <PluginBlocks blocks={panel.blocks} />
          </div>
        </div>
      ))}
    </section>
  );
}
