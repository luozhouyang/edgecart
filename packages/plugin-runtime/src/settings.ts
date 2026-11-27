import { CommerceError } from "@edgecart/commerce-core";
import {
  PluginBlockError,
  REDACTED_SETTING_VALUE,
  mergeSecretSettingUpdates,
  parseAdminConfig,
  validateSettingsValues,
  type SettingField,
} from "@edgecart/plugin-blocks";
import type { PluginManifest } from "@edgecart/plugin-sdk";

export interface PluginSettingsView {
  settings: Record<string, unknown>;
  secret_configured: Record<string, boolean>;
}

function asCommerceError(error: unknown): never {
  if (error instanceof PluginBlockError) {
    throw new CommerceError("invalid_data", error.message);
  }
  throw error;
}

/** Parses the settings schema; an invalid manifest is an invalid release. */
export function settingsSchemaForManifest(
  manifest: PluginManifest
): SettingField[] {
  try {
    return parseAdminConfig(manifest.admin).settings;
  } catch (error) {
    asCommerceError(error);
  }
}

/**
 * Plugin-facing settings view. Secrets are represented by the same redaction
 * sentinel the admin API uses; the plugin can round-trip it into
 * `settingsSet` without overwriting the stored value. `secret_configured`
 * distinguishes a set secret from a cleared one without exposing the value.
 */
export function pluginSettingsView(
  schema: SettingField[],
  settings: unknown
): PluginSettingsView {
  const source =
    typeof settings === "object" && settings !== null && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : {};
  const visible: Record<string, unknown> = {};
  const secretConfigured: Record<string, boolean> = {};
  // Only fields the manifest declares are visible. Legacy keys that are no
  // longer in the schema are not returned, so a renamed secret field cannot
  // leak through as an ordinary string.
  for (const field of schema) {
    const value = source[field.name];
    if (field.type === "secret") {
      const configured = typeof value === "string" && value.length > 0;
      secretConfigured[field.name] = configured;
      if (configured) {
        visible[field.name] = REDACTED_SETTING_VALUE;
      }
      continue;
    }
    if (value !== undefined) {
      visible[field.name] = value;
    }
  }
  return { settings: visible, secret_configured: secretConfigured };
}

/** Applies write-only secret semantics and schema validation. */
export function normalizePluginSettingsUpdate(
  schema: SettingField[],
  incoming: unknown,
  existing: unknown
): Record<string, unknown> {
  try {
    return validateSettingsValues(
      schema,
      mergeSecretSettingUpdates(schema, incoming, existing)
    );
  } catch (error) {
    asCommerceError(error);
  }
}

export function assertPluginSettingsSchema(schema: SettingField[]): void {
  if (schema.length === 0) {
    throw new CommerceError(
      "invalid_data",
      "Plugin does not declare a settings schema"
    );
  }
}

/** Keys whose stored value changed; used for audit rows without values. */
export function changedSettingKeys(
  before: unknown,
  after: Record<string, unknown>
): string[] {
  const previous =
    typeof before === "object" && before !== null && !Array.isArray(before)
      ? (before as Record<string, unknown>)
      : {};
  const keys = new Set([...Object.keys(previous), ...Object.keys(after)]);
  return [...keys]
    .filter(
      (key) =>
        JSON.stringify(previous[key]) !== JSON.stringify(after[key])
    )
    .sort();
}
