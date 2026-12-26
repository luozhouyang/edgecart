import { SelectField } from "@/components/common/select-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useUpdatePluginSettings } from "@/hooks/use-plugins";
import { adminErrorMessage } from "@/lib/admin/api";
import type { PluginInstallationDTO, PluginSettings } from "@edgecart/contract";
import {
  validateSettingsValues,
  PluginBlockError,
  type SettingField,
} from "@edgecart/plugin-blocks";
import { Loader2 } from "lucide-react";
import { useId, useState } from "react";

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

export function PluginSettings({
  installation,
  schema,
}: {
  installation: PluginInstallationDTO;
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
          <Textarea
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
            className="min-h-40 resize-y font-mono text-xs"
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
                  <Checkbox
                    id={id}
                    checked={values[field.name] === true}
                    onCheckedChange={(checked) =>
                      setValue(field.name, checked)
                    }
                    disabled={isSaving}
                    aria-describedby={help ? helpId : undefined}
                    className="mt-0.5"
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
                  <SelectField
                    id={id}
                    value={String(values[field.name] ?? "")}
                    onValueChange={(next) => setValue(field.name, next)}
                    options={[
                      {
                        value: "",
                        label: "Select…",
                        disabled: field.required,
                      },
                      ...(field.options ?? []).map((option) => ({
                        value: option.value,
                        label: option.label,
                      })),
                    ]}
                    placeholder="Select…"
                    disabled={isSaving}
                    required={field.required}
                    aria-describedby={help ? helpId : undefined}
                  />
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
