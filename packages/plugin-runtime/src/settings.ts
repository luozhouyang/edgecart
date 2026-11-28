import { CommerceError } from "@edgecart/commerce-core";
import {
  PluginBlockError,
  REDACTED_SETTING_VALUE,
  isSecretLikeSettingName,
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
    // Stored secrets are ciphertext. Validating the merged object would apply
    // the plaintext length/size limits to that ciphertext, so a large secret
    // would make every later settings save fail. Validate the submitted
    // plaintext against an empty placeholder, then restore preserved
    // ciphertext unchanged.
    const current =
      typeof existing === "object" &&
      existing !== null &&
      !Array.isArray(existing)
        ? (existing as Record<string, unknown>)
        : {};
    const preserved = new Map<string, string>();
    const scrubbedExisting: Record<string, unknown> = { ...current };
    const secretNames =
      schema.length === 0
        ? Object.keys(current).filter(isSecretLikeSettingName)
        : schema
            .filter((field) => field.type === "secret")
            .map((field) => field.name);
    for (const name of secretNames) {
      const value = current[name];
      if (typeof value === "string" && value.length > 0) {
        preserved.set(name, value);
        scrubbedExisting[name] = "";
      }
    }

    const validated = validateSettingsValues(
      schema,
      mergeSecretSettingUpdates(schema, incoming, scrubbedExisting)
    );
    const submitted =
      typeof incoming === "object" &&
      incoming !== null &&
      !Array.isArray(incoming)
        ? (incoming as Record<string, unknown>)
        : {};
    for (const [name, value] of preserved) {
      // Schema-less settings are replaced wholesale, so an omitted key means
      // deletion. Declared secret fields keep their stored value when omitted
      // or when the redacted sentinel is submitted.
      if (
        (schema.length > 0 && !(name in submitted)) ||
        submitted[name] === REDACTED_SETTING_VALUE
      ) {
        validated[name] = value;
      }
    }
    return validated;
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

/**
 * Reconciles stored settings with the target release's schema during an
 * upgrade. A field that was secret and is now declared as a normal string is
 * dropped instead of being exposed as configuration; removed or renamed keys
 * are dropped too. This is intentionally conservative: a merchant can enter a
 * newly non-secret value again, but a stored secret must never silently
 * become readable by the plugin or the admin API.
 */
export function settingsForUpgrade(
  fromSchema: SettingField[],
  toSchema: SettingField[],
  settings: unknown
): Record<string, unknown> {
  if (
    typeof settings !== "object" ||
    settings === null ||
    Array.isArray(settings)
  ) {
    return {};
  }
  const source = settings as Record<string, unknown>;
  if (toSchema.length === 0) {
    // Removing the schema removes the contract; only preserve settings when
    // both releases are schema-less legacy releases.
    return fromSchema.length === 0 ? source : {};
  }

  const previous = new Map(fromSchema.map((field) => [field.name, field]));
  const next: Record<string, unknown> = {};
  for (const field of toSchema) {
    if (!(field.name in source)) continue;
    const before = previous.get(field.name);
    if (fromSchema.length > 0 && !before) continue;
    if (before?.type === "secret" && field.type !== "secret") continue;
    if (
      fromSchema.length === 0 &&
      field.type !== "secret" &&
      isSecretLikeSettingName(field.name)
    ) {
      continue;
    }
    next[field.name] = source[field.name];
  }
  return next;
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
