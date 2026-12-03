/**
 * JSON-shaped values exchanged across the plugin boundary.
 *
 * Every alias names the domain aggregate that owns its values so call sites
 * stay self-describing. They share the same recursive model (scalars, arrays
 * and string-keyed objects) because plugins evolve payloads without
 * migrations.
 */

export type PluginScalar = string | number | boolean | null;

/** A value stored in an installation's merchant-configured settings. */
export type PluginSettingsValue =
  | PluginScalar
  | PluginSettingsValue[]
  | PluginSettings;

/** Merchant-configured installation settings. */
export type PluginSettings = { [key: string]: PluginSettingsValue };

/** A value passed to a hook. */
export type PluginHookPayloadValue =
  | PluginScalar
  | PluginHookPayloadValue[]
  | PluginHookPayload;

/** Data passed to a hook. */
export type PluginHookPayload = { [key: string]: PluginHookPayloadValue };

/** A value a hook may return to the kernel. */
export type PluginHookResultValue =
  | PluginScalar
  | PluginHookResultValue[]
  | PluginHookResultObject;

/** An object returned by a hook. */
export type PluginHookResultObject = { [key: string]: PluginHookResultValue };

/** A value stored in an installation's key/value store. */
export type PluginStorageValue =
  | PluginScalar
  | PluginStorageValue[]
  | PluginStorageObject;

/** An object stored in an installation's key/value store. */
export type PluginStorageObject = { [key: string]: PluginStorageValue };

/** A value a plugin may write to its logger. */
export type PluginLogValue = PluginScalar | PluginLogValue[] | PluginLogObject;

/** An object a plugin may write to its logger. */
export type PluginLogObject = { [key: string]: PluginLogValue };

/**
 * Narrows an untrusted hook result to a non-array object. Plugin responses are
 * produced by a sandboxed realm, so the runtime re-checks their shape instead
 * of trusting the invocation type.
 */
export function isPluginHookResultObject(
  value: PluginHookResultValue | undefined
): value is PluginHookResultObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
