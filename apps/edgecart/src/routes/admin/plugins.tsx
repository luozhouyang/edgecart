import {
  PluginBlocks,
  readPluginAdmin,
} from "@/components/admin/plugin-blocks";
import { Button } from "@/components/ui/button";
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
  pluginInstallBlockReason,
  readPluginManifest,
  useInstallPlugin,
  usePluginCatalog,
  usePluginInvocations,
  useSetPluginEnabled,
  useUninstallPlugin,
  useUpdatePluginSettings,
} from "@/hooks/use-plugins";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import type {
  PluginInstallationRpc,
  PluginReleaseRpc,
} from "@edgecart/plugin-runtime";
import type { PluginSettings } from "@edgecart/contract";
import {
  validateSettingsValues,
  PluginBlockError,
  type SettingField,
} from "@edgecart/plugin-blocks";
import { createFileRoute } from "@tanstack/react-router";
import {
  ChevronDown,
  Loader2,
  Puzzle,
  ShieldAlert,
  Store,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

export const Route = createFileRoute("/admin/plugins")({
  head: () => ({ meta: [{ title: "Plugins — EdgeCart" }] }),
  component: PluginsPage,
});

function PluginsPage() {
  const { currentStore } = useCurrentStore();
  const { releases, installations, error, isLoading } = usePluginCatalog();
  const [consentRelease, setConsentRelease] = useState<PluginReleaseRpc | null>(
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

const STATUS_TONES: Record<string, string> = {
  active:
    "border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200",
  disabled: "border-border bg-muted text-muted-foreground",
  failed:
    "border-destructive/30 bg-destructive/5 text-destructive",
  removed:
    "border-destructive/30 bg-destructive/5 text-destructive",
};

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium ${
        STATUS_TONES[status] ?? "border-amber-600/30 bg-amber-500/10 text-amber-900 dark:text-amber-200"
      }`}
    >
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 rounded-full bg-current"
      />
      {status.replaceAll("_", " ")}
    </span>
  );
}

function CapabilityList({
  capabilities,
  label = "Capabilities",
}: {
  capabilities: string[];
  label?: string;
}) {
  if (capabilities.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No {label.toLowerCase()} are declared.
      </p>
    );
  }
  return (
    <ul aria-label={label} className="flex flex-wrap gap-1.5">
      {capabilities.map((capability) => (
        <li
          key={capability}
          className="rounded-full border bg-muted/40 px-2 py-0.5 font-mono text-xs"
        >
          {capability}
        </li>
      ))}
    </ul>
  );
}

function InstalledPluginCard({
  installation,
  release,
}: {
  installation: PluginInstallationRpc;
  release: PluginReleaseRpc | null;
}) {
  const manifest = readPluginManifest(release);
  const admin = readPluginAdmin(release?.manifest);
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
          <details className="rounded-md border p-3">
            <summary className="cursor-pointer text-sm font-medium select-none">
              Plugin interface
            </summary>
            <div className="pt-3">
              <PluginBlocks blocks={admin.config.blocks} />
            </div>
          </details>
        )}

        {release ? (
          showSettings ? (
            <details className="rounded-md border p-3">
              <summary className="cursor-pointer text-sm font-medium select-none">
                Settings
              </summary>
              <div className="pt-3">
                <PluginSettings
                  installation={installation}
                  schema={settingsSchema}
                />
              </div>
            </details>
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
          <button
            type="button"
            aria-expanded={showInvocations}
            onClick={() => setShowInvocations((current) => !current)}
            className="inline-flex items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
          >
            <ChevronDown
              aria-hidden="true"
              className={`h-4 w-4 transition-transform ${
                showInvocations ? "rotate-180" : ""
              }`}
            />
            {showInvocations ? "Hide invocation log" : "Show invocation log"}
          </button>
          {showInvocations && <InvocationLog installId={installation.id} />}
        </div>
      </CardContent>
    </Card>
  );
}

function InvocationLog({ installId }: { installId: string }) {
  const { invocations, error, isLoading } = usePluginInvocations(installId);

  if (isLoading) {
    return <div className="mt-3 h-24 animate-pulse rounded-md bg-muted" />;
  }

  if (error) {
    return (
      <p role="alert" className="mt-3 text-xs text-destructive">
        {adminErrorMessage(error)}
      </p>
    );
  }

  if (invocations.length === 0) {
    return (
      <p className="mt-3 text-xs text-muted-foreground">
        No invocations have been recorded for this installation.
      </p>
    );
  }

  return (
    <div className="mt-3 overflow-x-auto rounded-md border">
      <table className="w-full text-xs">
        <thead className="bg-muted/40 text-left text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">
              Time
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Hook
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Status
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              Duration
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {invocations.map((invocation) => (
            <tr key={invocation.id}>
              <td className="px-3 py-2 align-top whitespace-nowrap text-muted-foreground">
                {new Date(invocation.createdAt).toLocaleString()}
              </td>
              <td className="px-3 py-2 align-top font-mono">
                {invocation.hook}
              </td>
              <td className="px-3 py-2 align-top">
                <span
                  className={
                    invocation.status === "ok"
                      ? "font-medium text-emerald-700 dark:text-emerald-300"
                      : invocation.status === "error" ||
                          invocation.status === "timeout" ||
                          invocation.status === "rejected"
                        ? "font-medium text-destructive"
                        : "text-muted-foreground"
                  }
                >
                  {invocation.status}
                </span>
                {invocation.errorCode && (
                  <span className="block text-muted-foreground">
                    {invocation.errorCode}
                  </span>
                )}
              </td>
              <td className="px-3 py-2 text-right align-top whitespace-nowrap">
                {invocation.durationMs === null
                  ? "—"
                  : `${invocation.durationMs} ms`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type SettingsDraft =
  | { ok: true; payload: PluginSettings }
  | { ok: false; error: string };

function initialSettingValues(
  schema: SettingField[],
  settings: PluginSettings
): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const field of schema) {
    const stored = settings[field.name];
    if (field.type === "boolean") {
      values[field.name] =
        typeof stored === "boolean"
          ? stored
          : typeof field.default === "boolean"
            ? field.default
            : false;
    } else if (field.type === "number") {
      const numeric =
        typeof stored === "number"
          ? stored
          : typeof field.default === "number"
            ? field.default
            : null;
      values[field.name] = numeric === null ? "" : String(numeric);
    } else if (field.type === "secret") {
      // Secrets are never echoed into the DOM; an unchanged field keeps the
      // stored value in the request payload.
      values[field.name] = "";
    } else {
      values[field.name] =
        typeof stored === "string"
          ? stored
          : typeof field.default === "string"
            ? field.default
            : "";
    }
  }
  return values;
}

function buildSettingsPayload(
  schema: SettingField[],
  values: Record<string, string | boolean>,
  settings: PluginSettings
): SettingsDraft {
  const payload: PluginSettings = {};
  for (const field of schema) {
    const value = values[field.name];
    if (field.type === "boolean") {
      payload[field.name] = value === true;
      continue;
    }
    const raw = typeof value === "string" ? value : "";
    if (raw.trim() === "") {
      if (field.type === "secret") {
        const stored = settings[field.name];
        if (typeof stored === "string" && stored.length > 0) {
          payload[field.name] = stored;
          continue;
        }
      }
      if (field.required) {
        return { ok: false, error: `${field.label} is required.` };
      }
      continue;
    }
    if (field.type === "number") {
      payload[field.name] = Number(raw);
    } else {
      payload[field.name] = raw;
    }
  }
  return { ok: true, payload };
}

function validationMessage<T>(error: T): string {
  if (error instanceof PluginBlockError) {
    return error.message;
  }
  return adminErrorMessage(error);
}

function fieldHelp(field: SettingField): string | null {
  const parts: string[] = [];
  if (field.description) {
    parts.push(field.description);
  }
  if (field.default !== undefined && field.type !== "secret") {
    parts.push(`Default: ${String(field.default)}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function hasStoredValue(
  settings: PluginSettings,
  name: string
): boolean {
  return typeof settings[name] === "string" && settings[name] !== "";
}

function PluginSettings({
  installation,
  schema,
}: {
  installation: PluginInstallationRpc;
  schema: SettingField[];
}) {
  const { updateSettings, isSaving } = useUpdatePluginSettings();
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    initialSettingValues(schema, installation.settings)
  );
  const [json, setJson] = useState(() =>
    JSON.stringify(installation.settings ?? {}, null, 2)
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const baseId = useId();

  function setValue(name: string, value: string | boolean) {
    setSaved(false);
    setFormError(null);
    setValues((current) => ({ ...current, [name]: value }));
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving) {
      return;
    }
    setFormError(null);
    setSaved(false);

    let payload: PluginSettings;
    if (schema.length === 0) {
      let parsed: PluginSettings;
      try {
        parsed = JSON.parse(json);
      } catch {
        setFormError("Settings must be valid JSON.");
        return;
      }
      try {
        payload = validateSettingsValues([], parsed);
      } catch (error) {
        setFormError(validationMessage(error));
        return;
      }
    } else {
      const draft = buildSettingsPayload(
        schema,
        values,
        installation.settings
      );
      if (!draft.ok) {
        setFormError(draft.error);
        return;
      }
      try {
        payload = validateSettingsValues(schema, draft.payload);
      } catch (error) {
        setFormError(validationMessage(error));
        return;
      }
    }

    try {
      await updateSettings({
        installationId: installation.id,
        settings: payload,
      });
      setSaved(true);
    } catch (error) {
      setFormError(adminErrorMessage(error));
    }
  }

  return (
    <form noValidate onSubmit={onSubmit} className="space-y-4">
      {schema.length === 0 ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${baseId}-json`}>Settings JSON</Label>
          <textarea
            id={`${baseId}-json`}
            value={json}
            onChange={(event) => {
              setSaved(false);
              setFormError(null);
              setJson(event.target.value);
            }}
            rows={8}
            spellCheck={false}
            disabled={isSaving}
            aria-describedby={`${baseId}-json-help`}
            className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 font-mono text-xs transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
          />
          <p
            id={`${baseId}-json-help`}
            className="text-xs text-muted-foreground"
          >
            This plugin does not declare a settings schema. Enter a JSON
            object.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {schema.map((field) => {
            const id = `${baseId}-${field.name}`;
            const help = fieldHelp(field);
            const helpId = `${id}-help`;
            const requiredMark = field.required ? (
              <span className="ml-1 text-destructive" aria-hidden="true">
                *
              </span>
            ) : null;
            const storedSecret =
              field.type === "secret" &&
              hasStoredValue(installation.settings, field.name);

            if (field.type === "boolean") {
              return (
                <div key={field.name} className="flex items-start gap-2">
                  <input
                    id={id}
                    type="checkbox"
                    checked={values[field.name] === true}
                    onChange={(event) =>
                      setValue(field.name, event.target.checked)
                    }
                    disabled={isSaving}
                    aria-describedby={help ? helpId : undefined}
                    className="mt-0.5 h-4 w-4 rounded border-input accent-foreground"
                  />
                  <div className="space-y-1">
                    <Label htmlFor={id}>
                      {field.label}
                      {requiredMark}
                    </Label>
                    {help && (
                      <p
                        id={helpId}
                        className="text-xs text-muted-foreground"
                      >
                        {help}
                      </p>
                    )}
                  </div>
                </div>
              );
            }

            return (
              <div key={field.name} className="space-y-1.5">
                <Label htmlFor={id}>
                  {field.label}
                  {requiredMark}
                </Label>
                {field.type === "select" ? (
                  <select
                    id={id}
                    value={String(values[field.name] ?? "")}
                    onChange={(event) =>
                      setValue(field.name, event.target.value)
                    }
                    disabled={isSaving}
                    required={field.required}
                    aria-describedby={help ? helpId : undefined}
                    className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <option value="" disabled={field.required}>
                      Select…
                    </option>
                    {(field.options ?? []).map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                ) : (
                  <Input
                    id={id}
                    type={
                      field.type === "secret"
                        ? "password"
                        : field.type === "number"
                          ? "number"
                          : "text"
                    }
                    inputMode={field.type === "number" ? "decimal" : undefined}
                    min={field.type === "number" ? field.min : undefined}
                    max={field.type === "number" ? field.max : undefined}
                    step={field.type === "number" ? "any" : undefined}
                    value={String(values[field.name] ?? "")}
                    onChange={(event) =>
                      setValue(field.name, event.target.value)
                    }
                    placeholder={
                      storedSecret
                        ? "Leave blank to keep the current value"
                        : field.placeholder
                    }
                    autoComplete={
                      field.type === "secret" ? "new-password" : "off"
                    }
                    disabled={isSaving}
                    required={field.required && !storedSecret}
                    aria-required={
                      field.required && !storedSecret ? true : undefined
                    }
                    aria-describedby={help ? helpId : undefined}
                  />
                )}
                {help && (
                  <p id={helpId} className="text-xs text-muted-foreground">
                    {help}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={isSaving}>
          {isSaving && <Loader2 className="animate-spin" aria-hidden="true" />}
          {isSaving ? "Saving…" : "Save settings"}
        </Button>
        {saved && (
          <p
            role="status"
            className="text-xs text-emerald-700 dark:text-emerald-300"
          >
            Settings saved.
          </p>
        )}
      </div>
    </form>
  );
}

function CatalogCard({
  release,
  onInstall,
}: {
  release: PluginReleaseRpc;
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

function installFailureMessage<T>(error: T): string {
  const message = adminErrorMessage(error);
  const installationLimit =
    /(plugin|installation).*(limit|maximum)|(limit|maximum).*(plugin|installation)|too many plugins/i.test(
      message
    );
  if (installationLimit && !/uninstall a plugin/i.test(message)) {
    return `${message} Uninstall a plugin before installing another.`;
  }
  return message;
}

function ConsentDialog({
  release,
  onClose,
}: {
  release: PluginReleaseRpc;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [accepted, setAccepted] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const { install, isInstalling, error: installError } = useInstallPlugin();
  const manifest = readPluginManifest(release);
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

  const mutationMessage = installError
    ? installFailureMessage(installError)
    : null;
  const visibleError = formError ?? mutationMessage;
  const capabilities = manifest?.capabilities ?? [];
  const allowedHosts = manifest?.allowedHosts ?? [];

  function handleCancel(event: React.SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    if (!isInstalling) {
      onClose();
    }
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!manifest || !accepted || isInstalling) {
      return;
    }
    setFormError(null);
    try {
      await install({
        releaseId: release.id,
        trustHash: release.trustHash,
        grantedCapabilities: manifest.capabilities,
      });
      onClose();
    } catch (error) {
      setFormError(installFailureMessage(error));
    }
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={handleCancel}
      onClick={(event) => {
        if (event.target === dialogRef.current && !isInstalling) {
          onClose();
        }
      }}
      className="w-[min(34rem,calc(100vw-2rem))] rounded-xl border bg-background p-0 text-foreground shadow-lg backdrop:bg-black/50"
    >
      <form onSubmit={onSubmit} className="space-y-4 p-6">
        <div className="space-y-1">
          <h2 id={titleId} className="text-lg font-semibold">
            Install {manifest?.name ?? release.pluginId}
          </h2>
          <p id={descriptionId} className="text-sm text-muted-foreground">
            Version {release.version} · confirm the trust contract below
            before installing.
          </p>
        </div>

        <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1">
          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Trust hash
            </h3>
            <code className="block rounded-md bg-muted px-2.5 py-1.5 font-mono text-xs break-all">
              {release.trustHash}
            </code>
            <p className="text-xs text-muted-foreground">
              Confirm this hash matches what the publisher announced. A
              different manifest produces a different hash.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Capabilities requested
            </h3>
            <CapabilityList
              capabilities={capabilities}
              label="Requested capabilities"
            />
            <p className="text-xs text-muted-foreground">
              All declared capabilities are granted together; partial grants
              are not supported.
            </p>
          </section>

          {allowedHosts.length > 0 && (
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Allowed hosts
              </h3>
              <p className="font-mono text-xs break-all">
                {allowedHosts.join(", ")}
              </p>
            </section>
          )}

          {!manifest && (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              This release has an invalid manifest and cannot be installed.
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
            disabled={isInstalling}
            className="mt-0.5 h-4 w-4 rounded border-input accent-foreground"
          />
          <span>
            I understand this plugin can access the listed capabilities.
          </span>
        </label>

        {visibleError && (
          <p role="alert" className="text-sm text-destructive">
            {visibleError}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isInstalling}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            disabled={!accepted || isInstalling || !manifest}
          >
            {isInstalling && (
              <Loader2 className="animate-spin" aria-hidden="true" />
            )}
            {isInstalling ? "Installing…" : "Install plugin"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
