import { ConsentPanel } from "@/components/admin/marketplace/consent-panel";
import { SettingsBackLink } from "@/components/admin/settings-back-link";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentStore } from "@/hooks/use-stores";
import { useMarketplace } from "@/hooks/use-marketplace";
import type {
  MarketplaceCatalogItem,
  MarketplaceReleasePreflight,
} from "@edgecart/marketplace-contract";
import type { MarketplaceUpdateDTO } from "@edgecart/contract";
import { Link, createFileRoute } from "@tanstack/react-router";
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  Package,
  RefreshCw,
  ShieldAlert,
  Store,
  Unplug,
} from "lucide-react";
import { useState } from "react";

export const Route = createFileRoute("/admin/marketplace")({
  head: () => ({ meta: [{ title: "Plugin marketplace — EdgeCart" }] }),
  component: MarketplacePage,
});

function MarketplacePage() {
  const { currentStore } = useCurrentStore();
  const marketplace = useMarketplace();
  const [query, setQuery] = useState("");
  const [pendingInstall, setPendingInstall] = useState<{
    item: MarketplaceCatalogItem;
    preflight: MarketplaceReleasePreflight;
  } | null>(null);
  const [pendingUpdate, setPendingUpdate] = useState<{
    update: MarketplaceUpdateDTO;
    preflight: MarketplaceReleasePreflight;
  } | null>(null);

  if (!currentStore) {
    return (
      <div className="flex flex-col items-center gap-2 p-16 text-muted-foreground">
        <Store className="h-8 w-8" aria-hidden="true" />
        <p className="text-sm">Select a store to connect the marketplace.</p>
      </div>
    );
  }

  const connection = marketplace.connection;
  const connected = connection?.status === "active";
  const needsReauth = connection?.status === "reauth_required";

  async function beginInstall(item: MarketplaceCatalogItem) {
    if (!item.latest_release) return;
    marketplace.setError(null);
    try {
      const preflight = await marketplace.preflight(
        item.latest_release.remote_release_id
      );
      setPendingInstall({ item, preflight });
    } catch (error) {
      marketplace.setError(
        error instanceof Error ? error.message : "Could not load the release"
      );
    }
  }

  async function beginUpdate(update: MarketplaceUpdateDTO) {
    if (!update.availableReleaseId) return;
    try {
      const preflight = await marketplace.preflight(update.availableReleaseId);
      setPendingUpdate({ update, preflight });
    } catch (error) {
      marketplace.setError(
        error instanceof Error ? error.message : "Could not load the update"
      );
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-8 p-8">
      <SettingsBackLink />
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <Package className="h-6 w-6" aria-hidden="true" />
            Plugin marketplace
          </h1>
          <p className="text-sm text-muted-foreground">
            Browse, install and update signed plugins for {currentStore.name}.
          </p>
        </div>
        <Link
          to="/admin/plugins"
          className="text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          Manage installed plugins
        </Link>
      </header>

      {marketplace.error && (
        <Alert variant="destructive">
          <ShieldAlert aria-hidden="true" />
          <AlertDescription>{marketplace.error}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            Marketplace connection
            {connected && (
              <Badge
                variant="outline"
                className="h-auto gap-1 bg-emerald-500/10 py-0.5 text-emerald-700 dark:text-emerald-300"
              >
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                Connected
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            Authorization is scoped to this store. Marketplace tokens never
            reach the browser.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {needsReauth && (
            <Alert className="border-amber-600/30 bg-amber-500/10">
              <AlertDescription className="text-amber-900 dark:text-amber-200">
                The marketplace authorization expired. Connect again to resume
                updates and downloads.
              </AlertDescription>
            </Alert>
          )}

          {connected && connection ? (
            <>
              <dl className="grid gap-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">Origin</dt>
                  <dd className="font-mono text-xs">
                    {connection.marketplaceOrigin}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Last sync</dt>
                  <dd>
                    {connection.lastSyncAt
                      ? new Date(connection.lastSyncAt).toLocaleString()
                      : "Not yet"}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Scopes</dt>
                  <dd className="font-mono text-xs">
                    {connection.scopes.join(" ")}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Last error</dt>
                  <dd className="text-xs">{connection.lastError ?? "None"}</dd>
                </div>
              </dl>

              <div className="flex flex-wrap items-end gap-4">
                <div className="space-y-1">
                  <Label htmlFor="marketplace-sync">Sync interval (minutes)</Label>
                  <Input
                    id="marketplace-sync"
                    type="number"
                    min={5}
                    max={60}
                    defaultValue={connection.syncIntervalMinutes}
                    className="w-32"
                    onBlur={(event) => {
                      const value = Number(event.target.value);
                      if (
                        Number.isInteger(value) &&
                        value >= 5 &&
                        value <= 60
                      ) {
                        void marketplace.updateSettings({
                          syncIntervalMinutes: value,
                        });
                      }
                    }}
                  />
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <Checkbox
                    id="marketplace-telemetry"
                    checked={connection.telemetryEnabled}
                    onCheckedChange={(checked) => {
                      void marketplace.updateSettings({
                        telemetryEnabled: checked,
                      });
                    }}
                  />
                  <Label
                    htmlFor="marketplace-telemetry"
                    className="font-normal"
                  >
                    Send install heartbeat
                  </Label>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void marketplace.checkUpdates()}
                  disabled={marketplace.busy}
                >
                  {marketplace.busy ? (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw aria-hidden="true" />
                  )}
                  Check updates
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  onClick={() => void marketplace.disconnect()}
                  disabled={marketplace.busy}
                >
                  <Unplug aria-hidden="true" />
                  Disconnect
                </Button>
              </div>
            </>
          ) : marketplace.attempt ? (
            <div className="space-y-3 rounded-lg border border-dashed p-4">
              <p className="text-sm">
                Open the marketplace and enter this code to authorize{" "}
                <strong>{currentStore.name}</strong>:
              </p>
              <p className="font-mono text-2xl font-bold tracking-widest">
                {marketplace.attempt.userCode}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() =>
                    window.open(
                      marketplace.attempt?.verificationUriComplete ??
                        marketplace.attempt?.verificationUri,
                      "_blank",
                      "noopener,noreferrer"
                    )
                  }
                >
                  <ExternalLink aria-hidden="true" />
                  Open marketplace
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void marketplace.pollConnect()}
                >
                  I approved it
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void marketplace.cancelConnect()}
                >
                  Cancel
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                This window polls the marketplace automatically. The code
                expires at{" "}
                {new Date(marketplace.attempt.expiresAt).toLocaleTimeString()}.
              </p>
            </div>
          ) : (
            <Button
              type="button"
              onClick={() => void marketplace.startConnect()}
              disabled={marketplace.busy}
            >
              {marketplace.busy && (
                <Loader2 className="animate-spin" aria-hidden="true" />
              )}
              Connect marketplace
            </Button>
          )}
        </CardContent>
      </Card>

      {connected && (
        <>
          <section className="space-y-4" aria-labelledby="updates-heading">
            <div className="flex items-end justify-between gap-4">
              <div>
                <h2 id="updates-heading" className="text-lg font-semibold">
                  Updates
                </h2>
                <p className="text-sm text-muted-foreground">
                  {marketplace.updates.length === 0
                    ? "No updates are waiting."
                    : `${marketplace.updates.length} update(s) available.`}
                </p>
              </div>
            </div>
            {marketplace.updates.map((update) => (
              <Card key={update.id}>
                <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      {update.pluginId}
                      {update.updateKind === "revoked" && (
                        <Badge
                          variant="destructive"
                          className="h-auto py-0.5"
                        >
                          Revoked
                        </Badge>
                      )}
                    </CardTitle>
                    <CardDescription>
                      {update.currentVersion} →{" "}
                      {update.availableVersion ?? "unavailable"} ·{" "}
                      {update.updateKind}
                      {update.trustChanged ? " · new permissions" : ""}
                      {update.blockedReason
                        ? ` · ${update.blockedReason}`
                        : ""}
                    </CardDescription>
                  </div>
                  <div className="flex gap-2">
                    {update.updateKind === "upgrade" && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => void beginUpdate(update)}
                      >
                        Review update
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void marketplace.dismissUpdate(update.pluginId)}
                    >
                      Dismiss
                    </Button>
                  </div>
                </CardHeader>
              </Card>
            ))}
          </section>

          <section className="space-y-4" aria-labelledby="catalog-heading">
            <div>
              <h2 id="catalog-heading" className="text-lg font-semibold">
                Catalog
              </h2>
              <p className="text-sm text-muted-foreground">
                Signed releases compatible with this EdgeCart version.
              </p>
            </div>
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void marketplace.search(query);
              }}
            >
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search plugins"
                aria-label="Search plugins"
              />
              <Button type="submit" variant="outline">
                Search
              </Button>
            </form>

            {marketplace.loading ? (
              <Skeleton className="h-40 rounded-xl" />
            ) : marketplace.catalog.length === 0 ? (
              <div className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
                No plugins match this search.
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {marketplace.catalog.map((item) => (
                  <Card key={item.listing_id}>
                    <CardHeader>
                      <CardTitle>{item.name}</CardTitle>
                      <CardDescription>
                        {item.publisher.display_name} ·{" "}
                        {item.latest_release
                          ? `v${item.latest_release.version}`
                          : "No published release"}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <p className="text-sm text-muted-foreground">
                        {item.summary}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span>{item.install_count} installs</span>
                        {item.category && <span>{item.category.name}</span>}
                        {item.latest_release && (
                          <span>
                            {item.latest_release.compatible
                              ? "Compatible"
                              : "Incompatible"}
                          </span>
                        )}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        disabled={!item.latest_release?.compatible}
                        onClick={() => void beginInstall(item)}
                      >
                        Install
                      </Button>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {pendingInstall && (
        <ConsentPanel
          title={`Install ${pendingInstall.preflight.release.manifest.name}`}
          preflight={pendingInstall.preflight}
          busy={marketplace.busy}
          onCancel={() => setPendingInstall(null)}
          onConfirm={async () => {
            const release = pendingInstall.preflight.release;
            const result = await marketplace.install({
              marketplaceReleaseId: release.remote_release_id,
              trustHash: release.trust_hash,
              grantedCapabilities: release.manifest.capabilities,
            });
            if (result) setPendingInstall(null);
          }}
        />
      )}

      {pendingUpdate && (
        <ConsentPanel
          title={`Update ${pendingUpdate.preflight.release.manifest.name}`}
          preflight={pendingUpdate.preflight}
          busy={marketplace.busy}
          onCancel={() => setPendingUpdate(null)}
          onConfirm={async () => {
            const release = pendingUpdate.preflight.release;
            const applied = await marketplace.applyUpdate({
              pluginId: pendingUpdate.update.pluginId,
              trustHash: release.trust_hash,
              grantedCapabilities: release.manifest.capabilities,
            });
            if (applied) setPendingUpdate(null);
          }}
        />
      )}
    </div>
  );
}
