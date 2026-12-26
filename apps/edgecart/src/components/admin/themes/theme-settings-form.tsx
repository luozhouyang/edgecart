import { SelectField } from "@/components/common/select-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import {
  useSaveThemeSettings,
  type ThemeInstallation,
} from "@/hooks/use-themes";
import { adminErrorMessage } from "@/lib/admin/api";
import type { ThemeManifest, ThemeSettingField } from "@edgecart/theme-sdk";
import { Loader2 } from "lucide-react";
import { useEffect, useId, useState } from "react";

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

export function ThemeSettingsForm({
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
                  <Checkbox
                    id={id}
                    checked={value === true}
                    onCheckedChange={(checked) =>
                      setValue(field.name, checked)
                    }
                    disabled={isSaving}
                    aria-describedby={help ? helpId : undefined}
                    className="mt-0.5"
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
                  <Textarea
                    id={id}
                    value={stringValue}
                    onChange={(event) =>
                      setValue(field.name, event.target.value)
                    }
                    rows={4}
                    disabled={isSaving}
                    aria-describedby={help ? helpId : undefined}
                    className="resize-y"
                  />
                ) : field.type === "select" ? (
                  <SelectField
                    id={id}
                    value={stringValue}
                    onValueChange={(next) => setValue(field.name, next)}
                    options={[
                      {
                        value: "",
                        label: "Select…",
                        disabled: field.required,
                      },
                      ...field.options.map((option) => ({
                        value: option.value,
                        label: option.label,
                      })),
                    ]}
                    placeholder="Select…"
                    disabled={isSaving}
                    required={field.required}
                    aria-describedby={help ? helpId : undefined}
                  />
                ) : field.type === "range" ? (
                  <div className="flex items-center gap-3">
                    <Slider
                      id={id}
                      value={
                        stringValue.trim() !== "" &&
                        Number.isFinite(Number(stringValue))
                          ? Number(stringValue)
                          : (field.min ?? 0)
                      }
                      min={field.min}
                      max={field.max}
                      step={field.step}
                      onValueChange={(next) =>
                        setValue(field.name, String(next))
                      }
                      disabled={isSaving}
                      aria-describedby={help ? helpId : undefined}
                      className="flex-1"
                    />
                    <span className="w-14 text-right font-mono text-xs">
                      {stringValue || "—"}
                    </span>
                  </div>
                ) : field.type === "color" ? (
                  <div className="flex items-center gap-2">
                    <Input
                      id={id}
                      type="color"
                      aria-label={`${field.label} color picker`}
                      value={colorValue(stringValue)}
                      onChange={(event) =>
                        setValue(field.name, event.target.value)
                      }
                      disabled={isSaving}
                      aria-describedby={help ? helpId : undefined}
                      className="h-8 w-10 cursor-pointer p-1"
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
