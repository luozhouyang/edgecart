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
  useDeactivateTheme,
  useDiscardThemeDraft,
  usePreviewTheme,
  useRollbackTheme,
  useSaveThemeSettings,
  useSaveThemeTemplates,
  useThemes,
  useUninstallTheme,
  useUpgradeTheme,
  type ThemeInstallation,
  type ThemeRelease,
} from "@/hooks/use-themes";
import { useCurrentStore } from "@/hooks/use-stores";
import { adminErrorMessage } from "@/lib/admin/api";
import {
  openPreviewPopup,
  parseTemplateDraft,
  themeCompatibilityWarnings,
  themeEditorKey,
  themeTemplateDraft,
  themeTemplateSaveKeys,
  themeTemplateSummaries,
  type ThemeTemplateSummary,
} from "@/lib/theme/admin-ui";
import type {
  ThemeManifest,
  ThemeSettingField,
} from "@edgecart/theme-sdk";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Loader2, Palette, ShieldAlert, Store } from "lucide-react";
import { useEffect, useId, useState } from "react";

export const Route = createFileRoute("/admin/themes_/$installId")({
  head: () => ({ meta: [{ title: "Theme — EdgeCart" }] }),
  component: ThemeDetailPage,
});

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

function ThemeDetailPage() {
  const { installId } = Route.useParams();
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
        <div className="h-8 w-40 animate-pulse rounded bg-muted" />
        <div className="h-48 animate-pulse rounded-xl bg-muted" />
        <div className="h-64 animate-pulse rounded-xl bg-muted" />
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
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4" aria-hidden="true" />
          <span>{adminErrorMessage(error)}</span>
        </div>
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

function BackLink() {
  return (
    <Link
      to="/admin/themes"
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      Back to themes
    </Link>
  );
}

function PreviewButton({ installation }: { installation: ThemeInstallation }) {
  const { previewTheme, isPreviewing } = usePreviewTheme();
  const [error, setError] = useState<string | null>(null);
  // Empty stored drafts must not show a phantom "Preview draft" button.
  const hasDraft =
    Object.keys(installation.draftSettings ?? {}).length > 0 ||
    Object.keys(installation.draftTemplateOverrides ?? {}).length > 0;

  async function open(mode: "published" | "draft") {
    if (isPreviewing) return;
    setError(null);
    const popup = openPreviewPopup();
    if (!popup) {
      setError("The preview window was blocked by the browser.");
      return;
    }
    try {
      const result = await previewTheme({
        installationId: installation.id,
        mode,
      });
      popup.location.href = result.url;
    } catch (previewError) {
      popup.close();
      setError(adminErrorMessage(previewError));
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => open("published")}
          disabled={isPreviewing}
        >
          {isPreviewing && (
            <Loader2 className="animate-spin" aria-hidden="true" />
          )}
          Preview
        </Button>
        {hasDraft && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => open("draft")}
            disabled={isPreviewing}
          >
            Preview draft
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function OverviewCard({
  installation,
  release,
  manifest,
  active,
}: {
  installation: ThemeInstallation;
  release: ThemeRelease | null;
  manifest: ThemeManifest | null;
  active: boolean;
}) {
  const slots = manifest?.slots ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Overview
          {active && (
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-600/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
              Active
            </span>
          )}
        </CardTitle>
        <CardDescription>
          {manifest?.description ?? "No description provided by the theme."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-muted-foreground">Installation id</dt>
            <dd className="font-mono text-xs break-all">{installation.id}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Theme id</dt>
            <dd className="font-mono text-xs break-all">{installation.themeId}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Version</dt>
            <dd>{installation.version}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Status</dt>
            <dd>{installation.status.replaceAll("_", " ")}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Source</dt>
            <dd>{manifest?.publisher?.name ?? "Installed package"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">License</dt>
            <dd>{manifest?.license ?? "Not declared"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Runtime</dt>
            <dd>{manifest?.runtime ?? "Unknown"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Published</dt>
            <dd>{formatDate(release?.publishedAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Trust hash</dt>
            <dd className="font-mono text-xs break-all">
              {installation.trustHash}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Manifest hash</dt>
            <dd className="font-mono text-xs break-all">
              {release?.manifestHash ?? "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Bundle hash</dt>
            <dd className="font-mono text-xs break-all">
              {release?.bundleHash ?? "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">Slots</dt>
            <dd>
              {slots.length === 0 ? (
                <span className="text-muted-foreground">None declared</span>
              ) : (
                <ul className="flex flex-wrap gap-1.5">
                  {slots.map((slot) => (
                    <li
                      key={slot}
                      className="rounded-full border bg-muted/40 px-2 py-0.5 font-mono text-xs"
                    >
                      {slot}
                    </li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
        </dl>
      </CardContent>
    </Card>
  );
}

function initialSettingsValues(
  fields: ThemeSettingField[],
  stored: Record<string, unknown>
): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const field of fields) {
    if (field.type === "heading") {
      continue;
    }
    const raw = stored[field.name];
    const value = raw === undefined || raw === null ? field.default : raw;
    if (field.type === "checkbox") {
      values[field.name] = value === true;
    } else {
      values[field.name] = value === undefined || value === null ? "" : String(value);
    }
  }
  return values;
}

type SettingsDraft =
  | { ok: true; settings: Record<string, unknown> }
  | { ok: false; error: string };

function buildSettingsPayload(
  fields: ThemeSettingField[],
  values: Record<string, string | boolean>
): SettingsDraft {
  const settings: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.type === "heading") {
      continue;
    }
    const value = values[field.name];
    if (field.type === "checkbox") {
      settings[field.name] = value === true;
      continue;
    }
    const raw = typeof value === "string" ? value : "";
    if (raw.trim() === "") {
      if (field.required) {
        return { ok: false, error: `${field.label} is required.` };
      }
      continue;
    }
    if (field.type === "number" || field.type === "range") {
      const numeric = Number(raw);
      if (!Number.isFinite(numeric)) {
        return { ok: false, error: `${field.label} must be a number.` };
      }
      settings[field.name] = numeric;
    } else {
      settings[field.name] = raw;
    }
  }
  return { ok: true, settings };
}

function fieldHelp(field: ThemeSettingField): string | null {
  if (!("description" in field) || !field.description) {
    return null;
  }
  return field.description;
}

function colorValue(value: string): string {
  return /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value)
    ? value.slice(0, 7)
    : "#000000";
}

function ThemeSettingsForm({
  installation,
  manifest,
}: {
  installation: ThemeInstallation;
  manifest: ThemeManifest;
}) {
  const fields = manifest.settings;
  const stored = installation.draftSettings ?? installation.settings;
  const storedSignature = JSON.stringify(stored);
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    initialSettingsValues(fields, stored)
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const { saveThemeSettings, isSaving } = useSaveThemeSettings();
  const baseId = useId();

  // Reset from server state only when settings themselves change. A template
  // save revalidates the installation but must not discard unsaved settings.
  useEffect(() => {
    setValues(initialSettingsValues(fields, stored));
  }, [storedSignature, installation.releaseId]);

  function setValue(name: string, value: string | boolean) {
    setSavedMessage(null);
    setFormError(null);
    setValues((current) => ({ ...current, [name]: value }));
  }

  async function save(mode: "draft" | "publish") {
    if (isSaving) {
      return;
    }
    setFormError(null);
    setSavedMessage(null);
    const draft = buildSettingsPayload(fields, values);
    if (!draft.ok) {
      setFormError(draft.error);
      return;
    }
    try {
      await saveThemeSettings({
        installationId: installation.id,
        settings: draft.settings,
        mode,
      });
      setSavedMessage(
        mode === "publish"
          ? "Published. The storefront is now using these settings."
          : "Draft saved."
      );
    } catch (error) {
      setFormError(adminErrorMessage(error));
    }
  }

  if (fields.every((field) => field.type === "heading")) {
    return (
      <div className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
        This theme does not declare editable settings.
      </div>
    );
  }

  return (
    <Card>
      <CardContent className="space-y-4 pt-4">
        <div className="grid gap-4 sm:grid-cols-2">
          {fields.map((field, index) => {
            if (field.type === "heading") {
              return (
                <div
                  key={`heading-${index}`}
                  className="border-b pb-1 sm:col-span-2"
                >
                  <h3 className="text-sm font-semibold">{field.label}</h3>
                </div>
              );
            }

            const id = `${baseId}-${field.name}`;
            const help = fieldHelp(field);
            const helpId = `${id}-help`;
            const value = values[field.name];
            const stringValue = typeof value === "string" ? value : "";

            if (field.type === "checkbox") {
              return (
                <div key={field.name} className="flex items-start gap-2">
                  <input
                    id={id}
                    type="checkbox"
                    checked={value === true}
                    onChange={(event) =>
                      setValue(field.name, event.target.checked)
                    }
                    disabled={isSaving}
                    aria-describedby={help ? helpId : undefined}
                    className="mt-0.5 h-4 w-4 rounded border-input accent-foreground"
                  />
                  <div className="space-y-1">
                    <Label htmlFor={id}>{field.label}</Label>
                    {help && (
                      <p id={helpId} className="text-xs text-muted-foreground">
                        {help}
                      </p>
                    )}
                  </div>
                </div>
              );
            }

            return (
              <div key={field.name} className="space-y-1.5">
                <Label htmlFor={id}>{field.label}</Label>

                {field.type === "textarea" ? (
                  <textarea
                    id={id}
                    value={stringValue}
                    onChange={(event) =>
                      setValue(field.name, event.target.value)
                    }
                    rows={4}
                    disabled={isSaving}
                    aria-describedby={help ? helpId : undefined}
                    className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                  />
                ) : field.type === "select" ? (
                  <select
                    id={id}
                    value={stringValue}
                    onChange={(event) =>
                      setValue(field.name, event.target.value)
                    }
                    disabled={isSaving}
                    aria-describedby={help ? helpId : undefined}
                    className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <option value="" disabled={field.required}>
                      Select…
                    </option>
                    {field.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                ) : field.type === "range" ? (
                  <div className="flex items-center gap-3">
                    <input
                      id={id}
                      type="range"
                      value={stringValue}
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      onChange={(event) =>
                        setValue(field.name, event.target.value)
                      }
                      disabled={isSaving}
                      aria-describedby={help ? helpId : undefined}
                      className="h-2 w-full cursor-pointer accent-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <span className="w-14 text-right font-mono text-xs">
                      {stringValue || "—"}
                    </span>
                  </div>
                ) : field.type === "color" ? (
                  <div className="flex items-center gap-2">
                    <input
                      id={id}
                      type="color"
                      aria-label={`${field.label} color picker`}
                      value={colorValue(stringValue)}
                      onChange={(event) =>
                        setValue(field.name, event.target.value)
                      }
                      disabled={isSaving}
                      aria-describedby={help ? helpId : undefined}
                      className="h-8 w-10 cursor-pointer rounded border border-input bg-transparent disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <Input
                      type="text"
                      aria-label={`${field.label} value`}
                      value={stringValue}
                      onChange={(event) =>
                        setValue(field.name, event.target.value)
                      }
                      placeholder="#000000"
                      disabled={isSaving}
                      aria-describedby={help ? helpId : undefined}
                    />
                  </div>
                ) : (
                  <Input
                    id={id}
                    type={field.type === "number" ? "number" : "text"}
                    inputMode={field.type === "number" ? "decimal" : undefined}
                    min={field.type === "number" ? field.min : undefined}
                    max={field.type === "number" ? field.max : undefined}
                    step={field.type === "number" ? "any" : undefined}
                    value={stringValue}
                    onChange={(event) =>
                      setValue(field.name, event.target.value)
                    }
                    placeholder={
                      field.type === "image"
                        ? "assets/image.png"
                        : field.type === "font"
                          ? "Font family or asset path"
                          : undefined
                    }
                    disabled={isSaving}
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

        {formError && (
          <p role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => save("draft")}
            disabled={isSaving}
          >
            {isSaving && <Loader2 className="animate-spin" aria-hidden="true" />}
            Save draft
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => save("publish")}
            disabled={isSaving}
          >
            {isSaving && <Loader2 className="animate-spin" aria-hidden="true" />}
            Publish
          </Button>
          {savedMessage && (
            <p
              role="status"
              className="text-xs text-emerald-700 dark:text-emerald-300"
            >
              {savedMessage}
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function initialTemplateDrafts(
  summaries: ThemeTemplateSummary[]
): Record<string, string> {
  const drafts: Record<string, string> = {};
  for (const summary of summaries) {
    drafts[summary.key] = themeTemplateDraft(summary.value);
  }
  return drafts;
}

function ThemeTemplatesSection({
  installation,
  release,
}: {
  installation: ThemeInstallation;
  release: ThemeRelease | null;
}) {
  const summaries = themeTemplateSummaries(
    release?.templates ?? null,
    installation.templateOverrides,
    installation.draftTemplateOverrides
  );
  const [drafts, setDrafts] = useState<Record<string, string>>(() =>
    initialTemplateDrafts(summaries)
  );
  const [initialDrafts, setInitialDrafts] = useState<Record<string, string>>(
    () => initialTemplateDrafts(summaries)
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const { saveThemeTemplates, isSavingTemplates } = useSaveThemeTemplates();
  const { discardThemeDraft, isDiscardingDraft } = useDiscardThemeDraft();
  const baseId = useId();
  const draftKeys = Object.keys(installation.draftTemplateOverrides ?? {});

  function setDraft(key: string, value: string) {
    setSavedMessage(null);
    setFormError(null);
    setDrafts((current) => ({ ...current, [key]: value }));
  }

  async function save(mode: "draft" | "publish") {
    if (isSavingTemplates || isDiscardingDraft) return;
    setFormError(null);
    setSavedMessage(null);

    const templates: Record<string, unknown> = {};
    const keysToSave = new Set(
      themeTemplateSaveKeys({
        keys: summaries.map((summary) => summary.key),
        drafts,
        initialDrafts,
        draftKeys,
        mode,
      })
    );
    for (const summary of summaries) {
      if (!keysToSave.has(summary.key)) continue;
      const draft = drafts[summary.key] ?? "";
      const parsed = parseTemplateDraft(draft);
      if (!parsed.ok) {
        setFormError(`${summary.key}: ${parsed.error}`);
        return;
      }
      templates[summary.key] = parsed.value;
    }

    if (Object.keys(templates).length === 0) {
      setSavedMessage(
        mode === "draft"
          ? "No template changes to save."
          : "No template changes to publish."
      );
      return;
    }

    try {
      await saveThemeTemplates({
        installationId: installation.id,
        templates,
        mode,
      });
      setInitialDrafts((current) => {
        const next = { ...current };
        for (const key of Object.keys(templates)) {
          next[key] = drafts[key] ?? "";
        }
        return next;
      });
      setSavedMessage(
        mode === "draft"
          ? "Template draft saved. It is not visible on the storefront."
          : "Template overrides published. The storefront is updated."
      );
    } catch (error) {
      setFormError(adminErrorMessage(error));
    }
  }

  async function discard() {
    if (isSavingTemplates || isDiscardingDraft) return;
    const hasSettingsDraft = Boolean(installation.draftSettings);
    const message = hasSettingsDraft
      ? "Discard all template drafts and settings drafts? This cannot be undone."
      : "Discard all template drafts? This cannot be undone.";
    if (!window.confirm(message)) return;
    setFormError(null);
    setSavedMessage(null);
    try {
      await discardThemeDraft(installation.id);
      const publishedSummaries = themeTemplateSummaries(
        release?.templates ?? null,
        installation.templateOverrides,
        null
      );
      const nextDrafts = initialTemplateDrafts(publishedSummaries);
      setDrafts(nextDrafts);
      setInitialDrafts(nextDrafts);
      setSavedMessage("Draft discarded.");
    } catch (error) {
      setFormError(adminErrorMessage(error));
    }
  }

  return (
    <Card>
      <CardContent className="space-y-4 pt-4">
        <div className="space-y-4">
          {summaries.map((summary) => {
            const id = `${baseId}-${summary.key}`;
            return (
              <div key={summary.key} className="rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">
                    <span className="font-mono">{summary.key}</span>
                  </h3>
                  <span className="text-xs text-muted-foreground">
                    {summary.source === "draft"
                      ? "Draft"
                      : summary.source === "override"
                        ? "Override"
                        : summary.source === "release"
                          ? "Release template"
                          : "Not declared"}
                  </span>
                </div>

                {summary.sections.length === 0 ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    No sections in this template.
                  </p>
                ) : (
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {summary.sections.map((section) => (
                      <li
                        key={section.id}
                        className="rounded-full border bg-muted/40 px-2 py-0.5 text-xs"
                      >
                        <span className="font-mono">{section.id}</span> ·{" "}
                        <span className="font-mono">{section.type}</span> ·{" "}
                        {section.zone}
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-3 space-y-1.5">
                  <Label htmlFor={id}>Override JSON</Label>
                  <textarea
                    id={id}
                    value={drafts[summary.key] ?? ""}
                    onChange={(event) =>
                      setDraft(summary.key, event.target.value)
                    }
                    rows={6}
                    disabled={isSavingTemplates}
                    spellCheck={false}
                    className="w-full resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 font-mono text-xs transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
                  />
                </div>
              </div>
            );
          })}
        </div>

        {formError && (
          <p role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}

        {savedMessage && (
          <p
            role="status"
            className="text-xs text-emerald-700 dark:text-emerald-300"
          >
            {savedMessage}
          </p>
        )}

        {draftKeys.length > 0 && (
          <p className="text-xs text-muted-foreground">
            Publish promotes all {draftKeys.length} saved template draft(s).
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => save("draft")}
            disabled={isSavingTemplates || isDiscardingDraft}
          >
            Save draft
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              if (
                draftKeys.length > 0 &&
                !window.confirm(
                  `Publish ${draftKeys.length} saved draft template(s) to the storefront?`
                )
              ) {
                return;
              }
              void save("publish");
            }}
            disabled={isSavingTemplates || isDiscardingDraft}
          >
            {draftKeys.length > 0 ? "Publish all drafts" : "Publish"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={discard}
            disabled={isSavingTemplates || isDiscardingDraft}
          >
            Discard draft
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function ThemeVersionsSection({
  installation,
  releases,
}: {
  installation: ThemeInstallation;
  releases: ThemeRelease[];
}) {
  const sameTheme = releases.filter(
    (release) => release.themeId === installation.themeId
  );
  const current =
    sameTheme.find((release) => release.id === installation.releaseId) ?? null;
  const upgradeOptions = sameTheme.filter(
    (release) =>
      release.id !== installation.releaseId &&
      !release.yankedAt &&
      release.reviewStatus === "approved"
  );
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const { upgradeTheme, isUpgrading } = useUpgradeTheme();
  const { rollbackTheme, isRollingBack } = useRollbackTheme();
  const selectId = useId();

  useEffect(() => {
    setSelected("");
  }, [installation.releaseId]);

  async function onUpgrade() {
    if (!selected || isUpgrading) {
      return;
    }
    setError(null);
    setMessage(null);
    try {
      await upgradeTheme({
        installationId: installation.id,
        releaseId: selected,
      });
      setMessage("Upgrade applied. The storefront is updated.");
    } catch (upgradeError) {
      setError(adminErrorMessage(upgradeError));
    }
  }

  async function onRollback() {
    if (isRollingBack) {
      return;
    }
    setError(null);
    setMessage(null);
    try {
      await rollbackTheme(installation.id);
      setMessage("Rolled back to the previous release.");
    } catch (rollbackError) {
      setError(adminErrorMessage(rollbackError));
    }
  }

  return (
    <Card>
      <CardContent className="space-y-5 pt-4">
        <div className="rounded-md border p-3">
          <p className="text-sm font-medium">Current release</p>
          <p className="text-xs text-muted-foreground">
            v{installation.version} · {installation.releaseId}
          </p>
          <p className="mt-1 font-mono text-xs break-all text-muted-foreground">
            {installation.trustHash}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Published {formatDate(current?.publishedAt)}
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor={selectId}>Upgrade to release</Label>
            <select
              id={selectId}
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
              disabled={isUpgrading || upgradeOptions.length === 0}
              className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <option value="" disabled>
                {upgradeOptions.length === 0
                  ? "No other approved releases"
                  : "Select a release…"}
              </option>
              {upgradeOptions.map((release) => (
                <option key={release.id} value={release.id}>
                  v{release.version}
                </option>
              ))}
            </select>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={onUpgrade}
            disabled={!selected || isUpgrading}
          >
            {isUpgrading && (
              <Loader2 className="animate-spin" aria-hidden="true" />
            )}
            Upgrade
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRollback}
            disabled={!installation.previousReleaseId || isRollingBack}
          >
            {isRollingBack && (
              <Loader2 className="animate-spin" aria-hidden="true" />
            )}
            Rollback
            {installation.previousVersion
              ? ` to v${installation.previousVersion}`
              : ""}
          </Button>
          {!installation.previousReleaseId && (
            <p className="text-xs text-muted-foreground">
              No previous release is recorded for this installation.
            </p>
          )}
        </div>

        {message && (
          <p
            role="status"
            className="text-xs text-emerald-700 dark:text-emerald-300"
          >
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {sameTheme.length > 0 && (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="bg-muted/40 text-left text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Version
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Status
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Published
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Release id
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {sameTheme.map((release) => {
                  const isCurrent = release.id === installation.releaseId;
                  return (
                    <tr
                      key={release.id}
                      className={isCurrent ? "bg-muted/30" : undefined}
                    >
                      <td className="px-3 py-2 font-medium">
                        v{release.version}
                        {isCurrent && (
                          <span className="ml-2 text-xs text-muted-foreground">
                            current
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2">{release.reviewStatus}</td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {formatDate(release.publishedAt)}
                      </td>
                      <td className="px-3 py-2 font-mono">{release.id}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ThemeDangerZone({
  installation,
  active,
}: {
  installation: ThemeInstallation;
  active: boolean;
}) {
  const navigate = useNavigate();
  const { deactivateTheme, isDeactivating } = useDeactivateTheme();
  const { uninstallTheme, isUninstalling } = useUninstallTheme();
  const [confirm, setConfirm] = useState<"deactivate" | "uninstall" | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);
  const busy = isDeactivating || isUninstalling;

  async function runDeactivate() {
    if (busy) {
      return;
    }
    setError(null);
    try {
      await deactivateTheme(installation.id);
      setConfirm(null);
    } catch (deactivateError) {
      setError(adminErrorMessage(deactivateError));
    }
  }

  async function runUninstall() {
    if (busy) {
      return;
    }
    setError(null);
    try {
      await uninstallTheme(installation.id);
      await navigate({ to: "/admin/themes" });
    } catch (uninstallError) {
      setError(adminErrorMessage(uninstallError));
    }
  }

  return (
    <Card>
      <CardContent className="space-y-3 pt-4">
        <div className="flex flex-wrap gap-2">
          {active && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setError(null);
                setConfirm("deactivate");
              }}
              disabled={busy}
            >
              Deactivate
            </Button>
          )}
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => {
              setError(null);
              setConfirm("uninstall");
            }}
            disabled={busy}
          >
            Uninstall
          </Button>
        </div>

        {confirm === "deactivate" && (
          <div className="rounded-md border border-amber-600/40 bg-amber-500/10 p-3 text-sm">
            <p>
              Deactivate this theme? The storefront falls back to the built-in
              theme.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={runDeactivate}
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
              Uninstall this theme? Its settings and install record are removed.
              This cannot be undone.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={runUninstall}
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

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <Link
          to="/admin/themes"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
        >
          Back to themes
        </Link>
      </CardContent>
    </Card>
  );
}
