import { ThemeManifestError } from "./errors";

export type ThemeSettingField =
  | {
      type: "text" | "textarea" | "color" | "font" | "image";
      name: string;
      label: string;
      default?: string;
      required?: boolean;
      description?: string;
      cssVar?: string;
    }
  | {
      type: "number" | "range";
      name: string;
      label: string;
      default?: number;
      min?: number;
      max?: number;
      step?: number;
      required?: boolean;
      description?: string;
      cssVar?: string;
    }
  | {
      type: "checkbox";
      name: string;
      label: string;
      default?: boolean;
      required?: boolean;
      description?: string;
      cssVar?: string;
    }
  | {
      type: "select";
      name: string;
      label: string;
      default?: string;
      options: { label: string; value: string }[];
      required?: boolean;
      description?: string;
      cssVar?: string;
    }
  | { type: "heading"; label: string };

export type ThemeSettingValue = string | number | boolean;

const NAME = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)*$/;
const CSS_VAR = /^--[a-z0-9-]+$/;
const COLOR = /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/;
const TYPES = new Set([
  "text",
  "textarea",
  "number",
  "range",
  "color",
  "select",
  "checkbox",
  "image",
  "font",
  "heading",
]);

function fail(path: string, message: string): never {
  throw new ThemeManifestError(`${path}: ${message}`);
}

function stringValue(value: unknown, path: string): string {
  if (typeof value !== "string") fail(path, "must be a string");
  return value;
}

const UNSAFE_ASSET_REFERENCE =
  /(?:javascript|vbscript)\s*:|data:|https?:\/\/|^\/\//i;

function assertSafeAssetReference(value: string, path: string): string {
  if (UNSAFE_ASSET_REFERENCE.test(value.trim())) {
    fail(path, "must be a relative asset path or font id");
  }
  return value;
}

export function parseThemeSettingsSchema(
  input: unknown
): ThemeSettingField[] {
  if (!Array.isArray(input)) fail("settings", "must be an array");
  const fields: ThemeSettingField[] = [];
  const names = new Set<string>();
  for (const [index, raw] of input.entries()) {
    const path = `settings[${index}]`;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      fail(path, "must be an object");
    }
    const field = raw as Record<string, unknown>;
    if (typeof field.type !== "string" || !TYPES.has(field.type)) {
      fail(`${path}.type`, "is invalid");
    }
    const label =
      typeof field.label === "string" && field.label.length > 0
        ? field.label
        : fail(`${path}.label`, "must be a non-empty string");
    if (field.type === "heading") {
      fields.push({ type: "heading", label });
      continue;
    }
    const name =
      typeof field.name === "string" && NAME.test(field.name)
        ? field.name
        : fail(`${path}.name`, "is invalid");
    if (names.has(name)) fail(`${path}.name`, "must be unique");
    names.add(name);
    const cssVar =
      field.cssVar === undefined
        ? undefined
        : typeof field.cssVar === "string" && CSS_VAR.test(field.cssVar)
          ? field.cssVar
          : fail(`${path}.cssVar`, "is invalid");
    const base = {
      name,
      label,
      ...(cssVar ? { cssVar } : {}),
      ...(field.required === true ? { required: true } : {}),
      ...(field.description === undefined
        ? {}
        : { description: stringValue(field.description, `${path}.description`) }),
    };
    switch (field.type) {
      case "text":
      case "textarea": {
        const def =
          field.default === undefined
            ? undefined
            : stringValue(field.default, `${path}.default`);
        fields.push({
          type: field.type,
          ...base,
          ...(def === undefined ? {} : { default: def }),
        });
        break;
      }
      case "font":
      case "image": {
        const def =
          field.default === undefined
            ? undefined
            : assertSafeAssetReference(
                stringValue(field.default, `${path}.default`),
                `${path}.default`
              );
        fields.push({
          type: field.type,
          ...base,
          ...(def === undefined ? {} : { default: def }),
        });
        break;
      }
      case "color": {
        const def =
          field.default === undefined
            ? undefined
            : stringValue(field.default, `${path}.default`);
        if (def !== undefined && !COLOR.test(def)) {
          fail(`${path}.default`, "must be a hex color");
        }
        fields.push({
          type: "color",
          ...base,
          ...(def === undefined ? {} : { default: def }),
        });
        break;
      }
      case "number":
      case "range": {
        const def =
          field.default === undefined
            ? undefined
            : Number(field.default);
        if (def !== undefined && !Number.isFinite(def)) {
          fail(`${path}.default`, "must be a number");
        }
        const min = field.min === undefined ? undefined : Number(field.min);
        const max = field.max === undefined ? undefined : Number(field.max);
        const step = field.step === undefined ? undefined : Number(field.step);
        if (min !== undefined && !Number.isFinite(min)) fail(`${path}.min`, "must be a number");
        if (max !== undefined && !Number.isFinite(max)) fail(`${path}.max`, "must be a number");
        if (step !== undefined && (!Number.isFinite(step) || step <= 0)) fail(`${path}.step`, "must be a positive number");
        fields.push({
          type: field.type,
          ...base,
          ...(def === undefined ? {} : { default: def }),
          ...(min === undefined ? {} : { min }),
          ...(max === undefined ? {} : { max }),
          ...(step === undefined ? {} : { step }),
        });
        break;
      }
      case "checkbox": {
        if (
          field.default !== undefined &&
          typeof field.default !== "boolean"
        ) {
          fail(`${path}.default`, "must be boolean");
        }
        fields.push({
          type: "checkbox",
          ...base,
          ...(field.default === undefined ? {} : { default: field.default }),
        });
        break;
      }
      case "select": {
        if (!Array.isArray(field.options) || field.options.length === 0) {
          fail(`${path}.options`, "must be a non-empty array");
        }
        const options = field.options.map((option, optionIndex) => {
          if (
            typeof option !== "object" ||
            option === null ||
            Array.isArray(option)
          ) {
            fail(`${path}.options[${optionIndex}]`, "must be an object");
          }
          const entry = option as Record<string, unknown>;
          if (typeof entry.label !== "string" || typeof entry.value !== "string") {
            fail(`${path}.options[${optionIndex}]`, "must have label and value");
          }
          return { label: entry.label, value: entry.value };
        });
        const def =
          field.default === undefined
            ? undefined
            : stringValue(field.default, `${path}.default`);
        if (def !== undefined && !options.some((option) => option.value === def)) {
          fail(`${path}.default`, "must match an option");
        }
        fields.push({
          type: "select",
          ...base,
          options,
          ...(def === undefined ? {} : { default: def }),
        });
        break;
      }
    }
  }
  return fields;
}

export type ThemeSettingsValidation =
  | { ok: true; values: Record<string, ThemeSettingValue> }
  | { ok: false; errors: string[] };

export function validateThemeSettings(
  schema: ThemeSettingField[],
  values: Record<string, unknown> | undefined
): ThemeSettingsValidation {
  const input = values ?? {};
  const output: Record<string, ThemeSettingValue> = {};
  const errors: string[] = [];
  for (const field of schema) {
    if (field.type === "heading") continue;
    const raw = input[field.name];
    if (raw === undefined) {
      if (field.default !== undefined) output[field.name] = field.default;
      else if (field.required) errors.push(`${field.name} is required`);
      continue;
    }
    switch (field.type) {
      case "color":
        if (typeof raw !== "string" || !COLOR.test(raw)) {
          errors.push(`${field.name} must be a hex color`);
        } else {
          output[field.name] = raw;
        }
        break;
      case "number":
      case "range":
        if (typeof raw !== "number" || !Number.isFinite(raw)) {
          errors.push(`${field.name} must be a number`);
        } else if (field.min !== undefined && raw < field.min) {
          errors.push(`${field.name} is below minimum`);
        } else if (field.max !== undefined && raw > field.max) {
          errors.push(`${field.name} is above maximum`);
        } else {
          output[field.name] = raw;
        }
        break;
      case "checkbox":
        if (typeof raw !== "boolean") {
          errors.push(`${field.name} must be boolean`);
        } else {
          output[field.name] = raw;
        }
        break;
      case "select":
        if (
          typeof raw !== "string" ||
          !field.options.some((option) => option.value === raw)
        ) {
          errors.push(`${field.name} is not an option`);
        } else {
          output[field.name] = raw;
        }
        break;
      case "image":
      case "font":
        if (typeof raw !== "string") {
          errors.push(`${field.name} must be a string`);
        } else if (UNSAFE_ASSET_REFERENCE.test(raw.trim())) {
          errors.push(
            `${field.name} must be a relative asset path or font id`
          );
        } else {
          output[field.name] = raw;
        }
        break;
      default:
        if (typeof raw !== "string") {
          errors.push(`${field.name} must be a string`);
        } else {
          output[field.name] = raw;
        }
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, values: output };
}

export function themeSettingsToCssVars(
  schema: ThemeSettingField[],
  values: Record<string, unknown>
): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const field of schema) {
    if (field.type === "heading") continue;
    const value = values[field.name];
    if (value === undefined || value === null) continue;
    vars[
      field.cssVar ?? `--theme-${field.name.replaceAll(".", "-")}`
    ] = String(value);
  }
  return vars;
}
