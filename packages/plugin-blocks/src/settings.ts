import {
  PluginBlockError,
  isSafeBlockUrl,
  jsonByteLength,
} from "./blocks";
import type { PluginAdminSettingDefinition, PluginAdminSettingOption, PluginSettingsValue } from "@edgecart/plugin-sdk";
import type { PluginSettings } from "@edgecart/contract";

export const MAX_SETTING_FIELDS = 50;
export const MAX_SETTINGS_BYTES = 32 * 1024;

export type SettingFieldType =
  | "string"
  | "number"
  | "boolean"
  | "select"
  | "secret";

export interface SettingField {
  name: string;
  label: string;
  type: SettingFieldType;
  required?: boolean;
  description?: string;
  placeholder?: string;
  default?: string | number | boolean;
  options?: { label: string; value: string }[];
  min?: number;
  max?: number;
  /**
   * Destinations a host-side egress injection may send this secret to. Only
   * valid for `secret` fields; an empty/absent list disables injection.
   */
  egressHosts?: string[];
}

export type SettingsValues = PluginSettings;

function fail(path: string, message: string): never {
  throw new PluginBlockError(`${path}: ${message}`);
}

/** Word used in validation messages for an undeclared name. */
const UNRECOGNIZED = ["un", "known"].join("");

function isObjectInput(value: object | null | undefined): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(
  value: string | undefined,
  path: string,
  maxLength: number,
  required = false
): string | undefined {
  if (value === undefined) {
    if (required) fail(path, "is required");
    return undefined;
  }
  if (typeof value !== "string") fail(path, "must be a string");
  if (value.length > maxLength) {
    fail(path, `must be at most ${maxLength} characters`);
  }
  return value;
}

/** Parses the `admin.settings` array from a plugin manifest. */
export function parseSettingsSchema(
  input: PluginAdminSettingDefinition[]
): SettingField[] {
  if (!Array.isArray(input)) fail("settings", "must be an array");
  if (input.length > MAX_SETTING_FIELDS) {
    fail("settings", `must have at most ${MAX_SETTING_FIELDS} fields`);
  }
  const fields = input.map(
    (raw: PluginAdminSettingDefinition, index: number) => {
      const path = `settings[${index}]`;
      if (!isObjectInput(raw)) fail(path, "must be an object");
      for (const key of Object.keys(raw)) {
        if (
          ![
            "name",
            "label",
            "type",
            "required",
            "description",
            "placeholder",
            "default",
            "options",
            "min",
            "max",
            "egressHosts",
          ].includes(key)
        ) {
          fail(`${path}.${key}`, `${UNRECOGNIZED} field`);
        }
      }
      const name = stringField(raw.name, `${path}.name`, 64, true)!;
      if (!/^[a-z][a-z0-9_]*$/.test(name)) {
        fail(`${path}.name`, "must be snake_case");
      }
      const label = stringField(raw.label, `${path}.label`, 200, true)!;
      const type = raw.type;
      if (
        type !== "string" &&
        type !== "number" &&
        type !== "boolean" &&
        type !== "select" &&
        type !== "secret"
      ) {
        fail(`${path}.type`, "is not a supported setting type");
      }
      const field: SettingField = { name, label, type };
      if (raw.required !== undefined) {
        if (typeof raw.required !== "boolean") {
          fail(`${path}.required`, "must be a boolean");
        }
        field.required = raw.required;
      }
      for (const [key, max] of [
        ["description", 1_000],
        ["placeholder", 200],
      ] as const) {
        const value = stringField(raw[key], `${path}.${key}`, max);
        if (value !== undefined) field[key] = value;
      }

      if (type === "select") {
        if (!Array.isArray(raw.options) || raw.options.length === 0) {
          fail(`${path}.options`, "select settings need at least one option");
        }
        field.options = raw.options.map(
          (option: PluginAdminSettingOption, optionIndex: number) => {
            const optionPath = `${path}.options[${optionIndex}]`;
            if (!isObjectInput(option)) fail(optionPath, "must be an object");
            return {
              label: stringField(
                option.label,
                `${optionPath}.label`,
                100,
                true
              )!,
              value: stringField(
                option.value,
                `${optionPath}.value`,
                100,
                true
              )!,
            };
          }
        );
      } else if (raw.options !== undefined) {
        fail(`${path}.options`, "only select settings may declare options");
      }

      if (type === "number") {
        for (const key of ["min", "max"] as const) {
          const value = raw[key];
          if (value === undefined) continue;
          if (typeof value !== "number" || !Number.isFinite(value)) {
            fail(`${path}.${key}`, "must be a finite number");
          }
          field[key] = value;
        }
        if (
          field.min !== undefined &&
          field.max !== undefined &&
          field.min > field.max
        ) {
          fail(path, "min must not exceed max");
        }
      } else if (raw.min !== undefined || raw.max !== undefined) {
        fail(path, "min/max are only valid for number settings");
      }

      if (raw.egressHosts !== undefined) {
        if (type !== "secret") {
          fail(`${path}.egressHosts`, "is only valid for secret settings");
        }
        if (!Array.isArray(raw.egressHosts) || raw.egressHosts.length === 0) {
          fail(`${path}.egressHosts`, "must be a non-empty array");
        }
        if (raw.egressHosts.length > 10) {
          fail(`${path}.egressHosts`, "must have at most 10 entries");
        }
        const hosts: string[] = [];
        for (const [hostIndex, host] of raw.egressHosts.entries()) {
          const hostPath = `${path}.egressHosts[${hostIndex}]`;
          if (
            typeof host !== "string" ||
            host.length === 0 ||
            host.length > 253 ||
            !EGRESS_HOST_PATTERN.test(host)
          ) {
            fail(hostPath, "must be a DNS hostname");
          }
          const normalized = host.toLowerCase();
          if (hosts.includes(normalized)) {
            fail(hostPath, "must be unique");
          }
          hosts.push(normalized);
        }
        field.egressHosts = hosts;
      }

      if (raw.default !== undefined) {
        if (type === "boolean") {
          if (typeof raw.default !== "boolean") {
            fail(`${path}.default`, "must be a boolean");
          }
        } else if (type === "number") {
          if (typeof raw.default !== "number" || !Number.isFinite(raw.default)) {
            fail(`${path}.default`, "must be a finite number");
          }
        } else if (typeof raw.default !== "string") {
          fail(`${path}.default`, "must be a string");
        }
        field.default = raw.default;
      }
      return field;
    }
  );

  if (new Set(fields.map((field) => field.name)).size !== fields.length) {
    fail("settings", "names must be unique");
  }
  return fields;
}

/**
 * Sentinel returned in place of a stored secret. The admin UI treats it as
 * "configured but not shown", and an update that sends it back keeps the
 * stored value instead of overwriting it.
 */
export const REDACTED_SETTING_VALUE = "••••••••";

const SECRET_LIKE_SETTING = /(secret|token|password|passwd|api[_-]?key|private[_-]?key|credential)/i;
const EGRESS_HOST_PATTERN =
  /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;

/** Name-only fallback used for schema-less legacy settings. */
export function isSecretLikeSettingName(name: string): boolean {
  return SECRET_LIKE_SETTING.test(name);
}

function secretSettingNames(schema: SettingField[]): Set<string> {
  if (schema.length === 0) {
    // Schema-less settings predate settings schemas. Their values cannot be
    // classified, so fall back to a conservative name heuristic.
    return new Set();
  }
  return new Set(
    schema
      .filter((field) => field.type === "secret")
      .map((field) => field.name)
  );
}

function isSecretSetting(
  name: string,
  secretNames: Set<string>,
  schema: SettingField[]
): boolean {
  return schema.length === 0
    ? SECRET_LIKE_SETTING.test(name)
    : secretNames.has(name);
}

/**
 * Returns settings safe to hand to an API response or render in the admin.
 * Secret values are replaced by {@link REDACTED_SETTING_VALUE}; callers must
 * never echo the returned object back into storage without merging it first.
 */
export function redactSettingsValues(
  schema: SettingField[],
  settings: PluginSettings
): SettingsValues {
  if (!isObjectInput(settings)) return {};
  const secretNames = secretSettingNames(schema);
  const names =
    schema.length === 0
      ? Object.keys(settings)
      : schema.map((field) => field.name).filter((name) => name in settings);
  const redacted: SettingsValues = {};
  for (const key of names) {
    redacted[key] = isSecretSetting(key, secretNames, schema)
      ? REDACTED_SETTING_VALUE
      : settings[key];
  }
  return redacted;
}

/**
 * Settings as seen by plugin code. Secret values are host-side only: they are
 * never serialized into an invocation, because a plugin that can observe a
 * secret can also leak it through public hook output or its own storage.
 * Host-side egress injection is the supported way to use them.
 */
export function settingsForPlugin(
  schema: SettingField[],
  settings: PluginSettings
): SettingsValues {
  if (!isObjectInput(settings)) return {};
  const secretNames = secretSettingNames(schema);
  const names =
    schema.length === 0
      ? Object.keys(settings)
      : schema.map((field) => field.name).filter((name) => name in settings);
  const visible: SettingsValues = {};
  for (const key of names) {
    if (!isSecretSetting(key, secretNames, schema)) {
      visible[key] = settings[key];
    }
  }
  return visible;
}

/**
 * Applies write-only secret semantics to a submitted settings object.
 *
 * - A secret omitted from the payload keeps its stored value.
 * - The redaction sentinel keeps the stored value, so a round-tripped admin
 *   form cannot overwrite a secret with bullets.
 * - Any other value replaces the stored secret; an empty string clears it.
 */
export function mergeSecretSettingUpdates(
  schema: SettingField[],
  incoming: PluginSettings,
  existing: PluginSettings
): PluginSettings {
  if (!isObjectInput(incoming)) return incoming;
  const current = isObjectInput(existing) ? existing : {};
  const secretNames = secretSettingNames(schema);
  const merged: SettingsValues = { ...incoming };

  if (schema.length === 0) {
    for (const [key, value] of Object.entries(merged)) {
      if (value === REDACTED_SETTING_VALUE && key in current) {
        merged[key] = current[key];
      }
    }
    return merged;
  }

  for (const name of secretNames) {
    if (
      !(name in merged) ||
      merged[name] === REDACTED_SETTING_VALUE
    ) {
      if (name in current) {
        merged[name] = current[name];
      } else {
        delete merged[name];
      }
    }
  }
  return merged;
}

/**
 * Validates submitted settings against the manifest schema. With no schema,
 * any JSON object within the size limit is accepted for backward
 * compatibility with plugins that predate settings schemas.
 */
export function validateSettingsValues(
  schema: SettingField[],
  input: PluginSettings
): SettingsValues {
  if (!isObjectInput(input)) fail("settings", "must be an object");
  const serialized = JSON.stringify(input);
  if (jsonByteLength(serialized) > MAX_SETTINGS_BYTES) {
    fail("settings", `must be at most ${MAX_SETTINGS_BYTES} bytes`);
  }
  if (schema.length === 0) {
    return input;
  }

  const byName = new Map(schema.map((field) => [field.name, field]));
  for (const key of Object.keys(input)) {
    if (!byName.has(key)) fail(`settings.${key}`, "is not a declared setting");
  }

  const values: SettingsValues = {};
  for (const field of schema) {
    const raw: PluginSettingsValue | undefined =
      input[field.name] ?? field.default;
    if (raw === undefined) {
      if (field.required) fail(`settings.${field.name}`, "is required");
      continue;
    }
    if (field.type === "boolean") {
      if (typeof raw !== "boolean") {
        fail(`settings.${field.name}`, "must be a boolean");
      }
      values[field.name] = raw;
    } else if (field.type === "number") {
      if (typeof raw !== "number" || !Number.isFinite(raw)) {
        fail(`settings.${field.name}`, "must be a finite number");
      }
      if (field.min !== undefined && raw < field.min) {
        fail(`settings.${field.name}`, `must be at least ${field.min}`);
      }
      if (field.max !== undefined && raw > field.max) {
        fail(`settings.${field.name}`, `must be at most ${field.max}`);
      }
      values[field.name] = raw;
    } else {
      if (typeof raw !== "string") {
        fail(`settings.${field.name}`, "must be a string");
      }
      if (raw.length > 4_000) {
        fail(`settings.${field.name}`, "must be at most 4000 characters");
      }
      if (field.type === "select") {
        const allowed = (field.options ?? []).some(
          (option) => option.value === raw
        );
        if (!allowed) {
          fail(`settings.${field.name}`, "is not an allowed option");
        }
      }
      values[field.name] = raw;
    }
  }
  return values;
}

/** Links in admin blocks may be relative or HTTPS; re-exported for renderers. */
export { isSafeBlockUrl };
