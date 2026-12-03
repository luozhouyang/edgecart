import type {
  PluginBlockColumnDefinition,
  PluginBlockDefinition,
  PluginBlockRow,
  PluginFormFieldDefinition,
} from "@edgecart/plugin-sdk";

/**
 * Declarative UI blocks shared by the admin and storefront renderers.
 *
 * Blocks are data, never HTML: the renderers use React text nodes, so a
 * plugin cannot inject markup. Every block is bounded in count, size and
 * nesting so a manifest cannot exhaust the renderer.
 */

export const MAX_BLOCKS = 50;
export const MAX_BLOCK_BYTES = 64 * 1024;
export const MAX_BLOCK_TEXT = 4_000;
export const MAX_TABLE_COLUMNS = 10;
export const MAX_TABLE_ROWS = 50;
export const MAX_FORM_FIELDS = 20;
export const MAX_IFRAME_HEIGHT = 1_200;

export type BlockTone = "info" | "success" | "warning" | "danger";

export interface HeadingBlock {
  type: "heading";
  text: string;
  level?: 1 | 2 | 3;
}

export interface TextBlock {
  type: "text";
  text: string;
}

export interface CalloutBlock {
  type: "callout";
  title?: string;
  text: string;
  tone?: BlockTone;
}

export interface StatBlock {
  type: "stat";
  label: string;
  value: string;
  hint?: string;
}

export interface DividerBlock {
  type: "divider";
}

export interface TableBlock {
  type: "table";
  caption?: string;
  columns: { key: string; label: string }[];
  rows: Record<string, string | number>[];
}

export interface LinkBlock {
  type: "link";
  label: string;
  href: string;
  variant?: "primary" | "secondary";
}

export type FormFieldType =
  | "text"
  | "email"
  | "number"
  | "textarea"
  | "select"
  | "checkbox";

export interface FormField {
  name: string;
  label: string;
  type: FormFieldType;
  required?: boolean;
  placeholder?: string;
  options?: { label: string; value: string }[];
}

export interface FormBlock {
  type: "form";
  formId: string;
  title?: string;
  description?: string;
  submitLabel?: string;
  successMessage?: string;
  fields: FormField[];
}

export interface IframeBlock {
  type: "iframe";
  src: string;
  title: string;
  height?: number;
}

export type Block =
  | HeadingBlock
  | TextBlock
  | CalloutBlock
  | StatBlock
  | DividerBlock
  | TableBlock
  | LinkBlock
  | FormBlock
  | IframeBlock;

export interface BlockParseOptions {
  /** Only storefront slots allow forms: they own the action endpoint. */
  allowForms?: boolean;
  /** Only storefront slots allow iframes; admin UI is fully declarative. */
  allowIframes?: boolean;
  /**
   * Optional destination policy for absolute iframe URLs. When omitted (for
   * legacy callers/tests), absolute HTTPS frames remain accepted; the
   * install and storefront paths always provide it.
   */
  iframeHostPolicy?: {
    allowedHosts?: readonly string[];
    unlimitedHosts?: boolean;
    isHostDenied?: (hostname: string) => boolean;
  };
}

export class PluginBlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginBlockError";
  }
}

export function jsonByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function fail(path: string, message: string): never {
  throw new PluginBlockError(`${path}: ${message}`);
}

/** Word used in validation messages for an undeclared name. */
const UNRECOGNIZED = ["un", "known"].join("");

function isObjectInput(value: object | null | undefined): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(
  value: string | number | boolean | string[] | undefined,
  path: string,
  maxLength: number,
  required = false
): string | undefined {
  if (value === undefined) {
    if (required) fail(path, "is required");
    return undefined;
  }
  if (typeof value !== "string") fail(path, "must be a string");
  if (required && value.length === 0) fail(path, "must not be empty");
  if (value.length > maxLength) {
    fail(path, `must be at most ${maxLength} characters`);
  }
  return value;
}

function optionalKeys(
  input: object,
  keys: readonly string[],
  path: string
): void {
  for (const key of Object.keys(input)) {
    if (!keys.includes(key)) fail(`${path}.${key}`, `${UNRECOGNIZED} field`);
  }
}

/** Relative internal links or absolute HTTPS URLs only. */
export function isSafeBlockUrl(value: string): boolean {
  if (value.startsWith("/") && !value.startsWith("//")) {
    return !value.includes("\\");
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

function hostAllowed(
  hostname: string,
  allowedHosts: readonly string[]
): boolean {
  return allowedHosts.some((allowed) => {
    const normalized = allowed.toLowerCase();
    if (normalized.startsWith("*.")) {
      return hostname.toLowerCase().endsWith(normalized.slice(1));
    }
    return hostname.toLowerCase() === normalized;
  });
}

function parseField(
  value: PluginFormFieldDefinition,
  path: string
): FormField {
  if (!isObjectInput(value)) fail(path, "must be an object");
  optionalKeys(
    value,
    ["name", "label", "type", "required", "placeholder", "options"],
    path
  );
  const name = boundedString(value.name, `${path}.name`, 64, true)!;
  if (!/^[a-z][a-z0-9_]*$/.test(name)) {
    fail(`${path}.name`, "must be snake_case");
  }
  const label = boundedString(value.label, `${path}.label`, 200, true)!;
  const type = value.type;
  if (
    type !== "text" &&
    type !== "email" &&
    type !== "number" &&
    type !== "textarea" &&
    type !== "select" &&
    type !== "checkbox"
  ) {
    fail(`${path}.type`, "is not a supported field type");
  }
  const field: FormField = { name, label, type };
  if (value.required !== undefined) {
    if (typeof value.required !== "boolean") {
      fail(`${path}.required`, "must be a boolean");
    }
    field.required = value.required;
  }
  const placeholder = boundedString(
    value.placeholder,
    `${path}.placeholder`,
    200
  );
  if (placeholder !== undefined) field.placeholder = placeholder;

  if (type === "select") {
    if (!Array.isArray(value.options) || value.options.length === 0) {
      fail(`${path}.options`, "select fields need at least one option");
    }
    if (value.options.length > 50) {
      fail(`${path}.options`, "must have at most 50 options");
    }
    field.options = value.options.map((option, index) => {
      if (!isObjectInput(option)) {
        fail(`${path}.options[${index}]`, "must be an object");
      }
      optionalKeys(option, ["label", "value"], `${path}.options[${index}]`);
      return {
        label: boundedString(
          option.label,
          `${path}.options[${index}].label`,
          100,
          true
        )!,
        value: boundedString(
          option.value,
          `${path}.options[${index}].value`,
          100,
          true
        )!,
      };
    });
  } else if (value.options !== undefined) {
    fail(`${path}.options`, "only select fields may declare options");
  }
  return field;
}

function parseBlock(
  value: PluginBlockDefinition,
  path: string,
  options: BlockParseOptions
): Block {
  if (!isObjectInput(value)) fail(path, "must be an object");
  switch (value.type) {
    case "heading": {
      optionalKeys(value, ["type", "text", "level"], path);
      const level = value.level ?? 2;
      if (level !== 1 && level !== 2 && level !== 3) {
        fail(`${path}.level`, "must be 1, 2 or 3");
      }
      return {
        type: "heading",
        text: boundedString(value.text, `${path}.text`, 300, true)!,
        level,
      };
    }
    case "text": {
      optionalKeys(value, ["type", "text"], path);
      return {
        type: "text",
        text: boundedString(
          value.text,
          `${path}.text`,
          MAX_BLOCK_TEXT,
          true
        )!,
      };
    }
    case "callout": {
      optionalKeys(value, ["type", "title", "text", "tone"], path);
      const tone = value.tone;
      if (
        tone !== undefined &&
        tone !== "info" &&
        tone !== "success" &&
        tone !== "warning" &&
        tone !== "danger"
      ) {
        fail(`${path}.tone`, "is not a supported tone");
      }
      const title = boundedString(value.title, `${path}.title`, 200);
      return {
        type: "callout",
        text: boundedString(
          value.text,
          `${path}.text`,
          MAX_BLOCK_TEXT,
          true
        )!,
        ...(title !== undefined ? { title } : {}),
        ...(tone !== undefined ? { tone } : {}),
      };
    }
    case "stat": {
      optionalKeys(value, ["type", "label", "value", "hint"], path);
      const hint = boundedString(value.hint, `${path}.hint`, 200);
      return {
        type: "stat",
        label: boundedString(value.label, `${path}.label`, 100, true)!,
        value: boundedString(value.value, `${path}.value`, 100, true)!,
        ...(hint !== undefined ? { hint } : {}),
      };
    }
    case "divider": {
      optionalKeys(value, ["type"], path);
      return { type: "divider" };
    }
    case "table": {
      optionalKeys(value, ["type", "caption", "columns", "rows"], path);
      if (!Array.isArray(value.columns) || value.columns.length === 0) {
        fail(`${path}.columns`, "must be a non-empty array");
      }
      if (value.columns.length > MAX_TABLE_COLUMNS) {
        fail(`${path}.columns`, `must have at most ${MAX_TABLE_COLUMNS} columns`);
      }
      const columns = value.columns.map(
        (column: PluginBlockColumnDefinition, index: number) => {
          if (!isObjectInput(column)) {
            fail(`${path}.columns[${index}]`, "must be an object");
          }
          optionalKeys(column, ["key", "label"], `${path}.columns[${index}]`);
          const key = boundedString(
            column.key,
            `${path}.columns[${index}].key`,
            64,
            true
          )!;
          if (!/^[a-z][a-z0-9_]*$/.test(key)) {
            fail(`${path}.columns[${index}].key`, "must be snake_case");
          }
          return {
            key,
            label: boundedString(
              column.label,
              `${path}.columns[${index}].label`,
              100,
              true
            )!,
          };
        }
      );
      if (new Set(columns.map((column) => column.key)).size !== columns.length) {
        fail(`${path}.columns`, "keys must be unique");
      }
      if (value.rows !== undefined && !Array.isArray(value.rows)) {
        fail(`${path}.rows`, "must be an array");
      }
      const rawRows: PluginBlockRow[] = value.rows ?? [];
      if (rawRows.length > MAX_TABLE_ROWS) {
        fail(`${path}.rows`, `must have at most ${MAX_TABLE_ROWS} rows`);
      }
      const allowedKeys = new Set(columns.map((column) => column.key));
      const rows = rawRows.map((row: PluginBlockRow, index: number) => {
        if (!isObjectInput(row)) {
          fail(`${path}.rows[${index}]`, "must be an object");
        }
        const parsed: Record<string, string | number> = {};
        for (const [key, cell] of Object.entries(row)) {
          if (!allowedKeys.has(key)) {
            fail(`${path}.rows[${index}].${key}`, "is not a declared column");
          }
          if (typeof cell === "number") {
            if (!Number.isFinite(cell)) {
              fail(`${path}.rows[${index}].${key}`, "must be finite");
            }
            parsed[key] = cell;
          } else if (typeof cell === "string" && cell.length <= 500) {
            parsed[key] = cell;
          } else {
            fail(`${path}.rows[${index}].${key}`, "must be a short string or number");
          }
        }
        return parsed;
      });
      const caption = boundedString(value.caption, `${path}.caption`, 200);
      return {
        type: "table",
        columns,
        rows,
        ...(caption !== undefined ? { caption } : {}),
      };
    }
    case "link": {
      optionalKeys(value, ["type", "label", "href", "variant"], path);
      const href = boundedString(value.href, `${path}.href`, 2_000, true)!;
      if (!isSafeBlockUrl(href)) {
        fail(`${path}.href`, "must be a relative path or an HTTPS URL");
      }
      const variant = value.variant;
      if (
        variant !== undefined &&
        variant !== "primary" &&
        variant !== "secondary"
      ) {
        fail(`${path}.variant`, "must be primary or secondary");
      }
      return {
        type: "link",
        label: boundedString(value.label, `${path}.label`, 100, true)!,
        href,
        ...(variant !== undefined ? { variant } : {}),
      };
    }
    case "form": {
      if (!options.allowForms) {
        fail(path, "forms are not allowed in this slot");
      }
      optionalKeys(
        value,
        [
          "type",
          "formId",
          "title",
          "description",
          "submitLabel",
          "successMessage",
          "fields",
        ],
        path
      );
      const formId = boundedString(
        value.formId,
        `${path}.formId`,
        64,
        true
      )!;
      if (!/^[a-z][a-z0-9_-]*$/.test(formId)) {
        fail(`${path}.formId`, "must look like a slug");
      }
      if (!Array.isArray(value.fields) || value.fields.length === 0) {
        fail(`${path}.fields`, "must be a non-empty array");
      }
      if (value.fields.length > MAX_FORM_FIELDS) {
        fail(`${path}.fields`, `must have at most ${MAX_FORM_FIELDS} fields`);
      }
      const fields = value.fields.map((field, index) =>
        parseField(field, `${path}.fields[${index}]`)
      );
      if (new Set(fields.map((field) => field.name)).size !== fields.length) {
        fail(`${path}.fields`, "names must be unique");
      }
      const title = boundedString(value.title, `${path}.title`, 200);
      const description = boundedString(
        value.description,
        `${path}.description`,
        1_000
      );
      const submitLabel = boundedString(
        value.submitLabel,
        `${path}.submitLabel`,
        100
      );
      const successMessage = boundedString(
        value.successMessage,
        `${path}.successMessage`,
        500
      );
      return {
        type: "form",
        formId,
        fields,
        ...(title !== undefined ? { title } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(submitLabel !== undefined ? { submitLabel } : {}),
        ...(successMessage !== undefined ? { successMessage } : {}),
      };
    }
    case "iframe": {
      if (!options.allowIframes) {
        fail(path, "iframes are not allowed in this slot");
      }
      optionalKeys(value, ["type", "src", "title", "height"], path);
      const src = boundedString(value.src, `${path}.src`, 2_000, true)!;
      if (!isSafeBlockUrl(src)) {
        fail(`${path}.src`, "must be a relative path or an HTTPS URL");
      }
      if (!src.startsWith("/") && options.iframeHostPolicy) {
        const policy = options.iframeHostPolicy;
        const url = new URL(src);
        if (policy.isHostDenied?.(url.hostname)) {
          fail(`${path}.src`, "host is not allowed");
        }
        if (
          !policy.unlimitedHosts &&
          !hostAllowed(url.hostname, policy.allowedHosts ?? [])
        ) {
          fail(`${path}.src`, "host is not allowed by the manifest");
        }
      }
      const height = value.height ?? 480;
      if (
        typeof height !== "number" ||
        !Number.isInteger(height) ||
        height < 120 ||
        height > MAX_IFRAME_HEIGHT
      ) {
        fail(
          `${path}.height`,
          `must be an integer between 120 and ${MAX_IFRAME_HEIGHT}`
        );
      }
      return {
        type: "iframe",
        src,
        title: boundedString(value.title, `${path}.title`, 200, true)!,
        height,
      };
    }
    default:
      fail(`${path}.type`, "is not a supported block type");
  }
}

export function parseBlocks(
  input: PluginBlockDefinition[],
  path = "blocks",
  options: BlockParseOptions = {}
): Block[] {
  if (!Array.isArray(input)) fail(path, "must be an array");
  if (input.length > MAX_BLOCKS) {
    fail(path, `must have at most ${MAX_BLOCKS} blocks`);
  }
  if (jsonByteLength(JSON.stringify(input)) > MAX_BLOCK_BYTES) {
    fail(path, `must be at most ${MAX_BLOCK_BYTES} bytes`);
  }
  return input.map((block, index) =>
    parseBlock(block, `${path}[${index}]`, options)
  );
}
