import type {
  Block,
  FormBlock,
  FormField,
  PluginStorefrontSlot,
} from "@edgecart/plugin-blocks";

/**
 * Types and pure helpers shared by the storefront plugin UI route and the
 * React renderer. Everything here is data-only: blocks are never HTML.
 */

export interface StorefrontPluginUi {
  install_id: string;
  plugin_id: string;
  version: string;
  slots: Partial<Record<PluginStorefrontSlot, Block[]>>;
}

export interface StorefrontPluginUiResponse {
  plugins: StorefrontPluginUi[];
}

export interface StorefrontPluginFormResponse {
  result: unknown;
}

/** One response must stay small enough for a CDN-cached storefront call. */
export const MAX_PLUGIN_UI_INSTALLATIONS = 32;
export const MAX_PLUGIN_UI_BYTES = 64 * 1024;
export const MAX_PLUGIN_FORM_BYTES = 16 * 1024;

/**
 * Server-side caps per field type. The manifest parser already bounds field
 * names/labels, so these only bound the buyer-supplied value.
 */
export const MAX_FORM_VALUE_LENGTH = 1_000;
export const MAX_FORM_TEXTAREA_LENGTH = 4_000;
export const MAX_FORM_EMAIL_LENGTH = 254;
const MAX_ACTION_MESSAGE_LENGTH = 500;

export type PluginFormValue = string | number | boolean;

export type PluginFormValidation =
  | { ok: true; values: Record<string, PluginFormValue> }
  | { ok: false; errors: string[] };

export type StorefrontActionOutcome =
  | { status: "ok"; value: unknown }
  | { status: "unavailable" }
  | { status: "failed" }
  | { status: "rejected"; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function jsonByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

/**
 * Caps the installation list and the serialized payload. Overflow entries are
 * skipped rather than truncating a plugin's blocks, so a single pathological
 * manifest cannot consume the budget of every plugin behind it.
 */
export function capPluginUiResponse(
  entries: StorefrontPluginUi[],
  limits: { maxPlugins?: number; maxBytes?: number } = {}
): StorefrontPluginUiResponse {
  const maxPlugins = limits.maxPlugins ?? MAX_PLUGIN_UI_INSTALLATIONS;
  const maxBytes = limits.maxBytes ?? MAX_PLUGIN_UI_BYTES;
  const plugins: StorefrontPluginUi[] = [];

  for (const entry of entries) {
    if (plugins.length >= maxPlugins) break;
    const candidate = { plugins: [...plugins, entry] };
    if (jsonByteLength(JSON.stringify(candidate)) > maxBytes) continue;
    plugins.push(entry);
  }

  return { plugins };
}

/**
 * A relative iframe src is served by the isolated asset Worker. When the
 * deployment configures that origin, make the URL absolute here (the browser
 * never sees deployment bindings); otherwise leave it relative rather than
 * inventing an origin.
 */
export function resolvePluginIframeSrc(
  src: string,
  assetsOrigin: string | undefined
): string {
  if (!assetsOrigin || !src.startsWith("/") || src.startsWith("//")) {
    return src;
  }
  try {
    const origin = new URL(assetsOrigin.trim());
    if (origin.protocol !== "https:" && origin.protocol !== "http:") {
      return src;
    }
    return new URL(src, origin.origin).toString();
  } catch {
    return src;
  }
}

/** Applies {@link resolvePluginIframeSrc} to every iframe block. */
export function preparePluginBlocks(
  blocks: Block[],
  assetsOrigin: string | undefined
): Block[] {
  return blocks.map((block) =>
    block.type === "iframe"
      ? {
          ...block,
          src: resolvePluginIframeSrc(block.src, assetsOrigin),
        }
      : block
  );
}

/** Finds the form a buyer is submitting across all storefront slots. */
export function findPluginFormBlock(
  slots: Partial<Record<PluginStorefrontSlot, Block[]>>,
  formId: string
): FormBlock | null {
  for (const blocks of Object.values(slots)) {
    for (const block of blocks ?? []) {
      if (block.type === "form" && block.formId === formId) {
        return block;
      }
    }
  }
  return null;
}

function isMissing(
  field: FormField,
  value: unknown
): boolean {
  if (value === undefined || value === null) return true;
  if (field.type === "checkbox") return value === false;
  return typeof value === "string" && value.trim().length === 0;
}

/**
 * Validates buyer input against the manifest's declared fields. Only declared
 * keys are accepted; values are typed per field so the plugin receives a
 * predictable payload. Messages are host-generated, never plugin text.
 */
export function validatePluginFormValues(
  fields: FormField[],
  input: unknown
): PluginFormValidation {
  if (!isRecord(input)) {
    return { ok: false, errors: ["values must be an object"] };
  }
  if (jsonByteLength(JSON.stringify(input)) > MAX_PLUGIN_FORM_BYTES) {
    return { ok: false, errors: ["Form values are too large"] };
  }

  const declared = new Map(fields.map((field) => [field.name, field]));
  const errors: string[] = [];
  const values: Record<string, PluginFormValue> = {};

  for (const key of Object.keys(input)) {
    if (!declared.has(key)) {
      errors.push(`Unknown field: ${key}`);
    }
  }

  for (const field of fields) {
    const raw = input[field.name];

    if (isMissing(field, raw)) {
      if (field.required) {
        errors.push(`${field.label} is required`);
      }
      continue;
    }

    switch (field.type) {
      case "text": {
        if (typeof raw !== "string") {
          errors.push(`${field.label} must be text`);
          break;
        }
        if (raw.length > MAX_FORM_VALUE_LENGTH) {
          errors.push(
            `${field.label} must be at most ${MAX_FORM_VALUE_LENGTH} characters`
          );
          break;
        }
        values[field.name] = raw;
        break;
      }
      case "textarea": {
        if (typeof raw !== "string") {
          errors.push(`${field.label} must be text`);
          break;
        }
        if (raw.length > MAX_FORM_TEXTAREA_LENGTH) {
          errors.push(
            `${field.label} must be at most ${MAX_FORM_TEXTAREA_LENGTH} characters`
          );
          break;
        }
        values[field.name] = raw;
        break;
      }
      case "email": {
        if (typeof raw !== "string") {
          errors.push(`${field.label} must be an email address`);
          break;
        }
        if (
          raw.length > MAX_FORM_EMAIL_LENGTH ||
          !/^[^\s@]+@[^\s@]+$/.test(raw)
        ) {
          errors.push(`${field.label} must be a valid email address`);
          break;
        }
        values[field.name] = raw;
        break;
      }
      case "number": {
        if (typeof raw !== "number" || !Number.isFinite(raw)) {
          errors.push(`${field.label} must be a number`);
          break;
        }
        values[field.name] = raw;
        break;
      }
      case "select": {
        if (typeof raw !== "string") {
          errors.push(`${field.label} must be one of the allowed options`);
          break;
        }
        const allowed = (field.options ?? []).some(
          (option) => option.value === raw
        );
        if (!allowed) {
          errors.push(`${field.label} must be one of the allowed options`);
          break;
        }
        values[field.name] = raw;
        break;
      }
      case "checkbox": {
        if (typeof raw !== "boolean") {
          errors.push(`${field.label} must be true or false`);
          break;
        }
        values[field.name] = raw;
        break;
      }
      default:
        // Unreachable while the parser owns the union, but never trust input
        // shapes at a boundary.
        errors.push(`${field.label} has an unsupported type`);
    }
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, values };
}

/**
 * Reads the kernel's per-install result. The kernel returns a `results` array
 * (one entry per invoked installation); an installation that is no longer
 * active yields no entry. A plugin's own `{ ok: false, message }` value is
 * surfaced as a rejection with a bounded, safe message.
 */
export function readStorefrontActionOutcome(
  result: unknown,
  installId: string
): StorefrontActionOutcome {
  let value: unknown;

  if (isRecord(result) && Array.isArray(result.results)) {
    const entry = result.results.find(
      (candidate) =>
        isRecord(candidate) && candidate.installId === installId
    ) as Record<string, unknown> | undefined;
    if (!entry) return { status: "unavailable" };
    if (entry.ok !== true) return { status: "failed" };
    value = entry.value;
  } else if (isRecord(result) && "value" in result) {
    // Tolerates a plain `{ value }` envelope (test doubles, future kernels).
    value = result.value;
  } else {
    value = result;
  }

  if (isRecord(value) && value.ok === false) {
    const message =
      typeof value.message === "string"
        ? value.message.trim().slice(0, MAX_ACTION_MESSAGE_LENGTH)
        : "";
    return {
      status: "rejected",
      message: message || "The plugin rejected this submission",
    };
  }

  return { status: "ok", value };
}
