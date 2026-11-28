import { PluginBlockError, isSafeBlockUrl, jsonByteLength } from "./blocks";

/**
 * Admin console blocks.
 *
 * Sandboxed plugins never ship JavaScript, CSS or HTML to the admin. Instead
 * they return this bounded data model and the host renders it with its own
 * React components. The shapes intentionally follow EmDash's Block Kit so
 * plugin authors have a familiar contract.
 */

export const ADMIN_MAX_PAGES = 50;
export const ADMIN_MAX_RESPONSE_BYTES = 256 * 1024;
export const ADMIN_MAX_DEPTH = 20;
export const ADMIN_MAX_NODES = 2_000;
export const ADMIN_MAX_ARRAY_ITEMS = 1_000;
export const ADMIN_MAX_STRING_BYTES = 64 * 1024;
export const ADMIN_MAX_FORM_FIELDS = 100;
export const ADMIN_MAX_TABLE_ROWS = 1_000;
export const ADMIN_MAX_TABLE_COLUMNS = 50;
export const ADMIN_MAX_CHART_POINTS = 1_000;
export const ADMIN_MAX_ACTION_ID = 64;
export const ADMIN_MAX_PAGE_PATH = 64;

const ADMIN_PAGE_PATTERN = /^[a-z][a-z0-9-]*$/;
const ADMIN_ACTION_PATTERN = /^[a-z][a-z0-9_.:-]*$/;
const ADMIN_SETTING_NAME = /^[a-z][a-z0-9_]*$/;
const CODE_LANGUAGES = new Set(["ts", "tsx", "jsonc", "bash", "css"]);

export interface AdminQuery {
  cursor?: string;
  sort?: string;
  direction?: "asc" | "desc";
  filters?: Record<string, string | number | boolean>;
}

export interface AdminPageDefinition {
  path: string;
  label: string;
  icon?: string;
}

export type AdminNavigateTarget =
  | { kind: "plugin-page"; path: string }
  | { kind: "external"; url: string };

export interface AdminConfirmDialog {
  title: string;
  text: string;
  confirm: string;
  deny: string;
  style?: "danger";
}

export interface AdminTextInputElement {
  type: "text_input";
  action_id: string;
  label: string;
  placeholder?: string;
  initial_value?: string;
  multiline?: boolean;
}

export interface AdminNumberInputElement {
  type: "number_input";
  action_id: string;
  label: string;
  initial_value?: number;
  min?: number;
  max?: number;
}

export interface AdminSelectElement {
  type: "select";
  action_id: string;
  label: string;
  options: Array<{ label: string; value: string }>;
  initial_value?: string;
}

export interface AdminToggleElement {
  type: "toggle";
  action_id: string;
  label: string;
  description?: string;
  initial_value?: boolean;
}

export interface AdminSecretInputElement {
  type: "secret_input";
  action_id: string;
  label: string;
  placeholder?: string;
  has_value?: boolean;
}

export interface AdminCheckboxElement {
  type: "checkbox";
  action_id: string;
  label: string;
  options: Array<{ label: string; value: string }>;
  initial_value?: string[];
}

export interface AdminDateInputElement {
  type: "date_input";
  action_id: string;
  label: string;
  initial_value?: string;
  placeholder?: string;
}

export interface AdminComboboxElement {
  type: "combobox";
  action_id: string;
  label: string;
  options: Array<{ label: string; value: string }>;
  initial_value?: string;
  placeholder?: string;
}

export interface AdminRadioElement {
  type: "radio";
  action_id: string;
  label: string;
  options: Array<{ label: string; value: string }>;
  initial_value?: string;
}

export interface AdminInputElementBase {
  required?: boolean;
}

export type AdminInputElement = (
  | AdminTextInputElement
  | AdminNumberInputElement
  | AdminSelectElement
  | AdminToggleElement
  | AdminSecretInputElement
  | AdminCheckboxElement
  | AdminDateInputElement
  | AdminComboboxElement
  | AdminRadioElement
) &
  AdminInputElementBase;

export interface AdminButtonElement {
  type: "button";
  action_id: string;
  label: string;
  style?: "primary" | "danger" | "secondary";
  value?: unknown;
  confirm?: AdminConfirmDialog;
}

export interface AdminLinkElement {
  type: "link";
  label: string;
  target: AdminNavigateTarget;
  appearance?: "inline" | "primary" | "secondary";
}

export interface AdminMenuElement {
  type: "menu";
  action_id: string;
  label: string;
  items: Array<{ label: string; value: string }>;
  style?: "primary" | "secondary";
}

export type AdminActionElement =
  | AdminButtonElement
  | AdminLinkElement
  | AdminMenuElement;

export type AdminFormField = AdminInputElement & {
  condition?:
    | { field: string; eq: unknown; neq?: never }
    | { field: string; neq: unknown; eq?: never };
};

export interface AdminHeaderBlock {
  type: "header";
  block_id?: string;
  text: string;
}

export interface AdminSectionBlock {
  type: "section";
  block_id?: string;
  text: string;
  accessory?: AdminActionElement;
}

export interface AdminDividerBlock {
  type: "divider";
  block_id?: string;
}

export interface AdminFieldsBlock {
  type: "fields";
  block_id?: string;
  fields: Array<{ label: string; value: string }>;
}

export interface AdminTableBlock {
  type: "table";
  block_id?: string;
  columns: Array<{
    key: string;
    label: string;
    format?:
      | "text"
      | "badge"
      | "relative_time"
      | "number"
      | "code"
      | "element";
    sortable?: boolean;
  }>;
  rows: Array<Record<string, unknown>>;
  next_cursor?: string;
  page_action_id?: string;
  empty_text?: string;
}

export interface AdminActionsBlock {
  type: "actions";
  block_id?: string;
  elements: AdminActionElement[];
}

export interface AdminStatsBlock {
  type: "stats";
  block_id?: string;
  items: Array<{
    label: string;
    value: string | number;
    description?: string;
    trend?: "up" | "down" | "neutral";
  }>;
}

export interface AdminFormBlock {
  type: "form";
  block_id?: string;
  fields: AdminFormField[];
  submit: { label: string; action_id: string };
}

export interface AdminImageBlock {
  type: "image";
  block_id?: string;
  url: string;
  alt: string;
  title?: string;
}

export interface AdminContextBlock {
  type: "context";
  block_id?: string;
  text: string;
}

export interface AdminColumnsBlock {
  type: "columns";
  block_id?: string;
  columns: AdminBlock[][];
}

export interface AdminTimeseriesChart {
  chart_type: "timeseries";
  style?: "line" | "bar";
  series: Array<{
    name: string;
    data: Array<[number, number]>;
    color?: string;
  }>;
  x_axis_name?: string;
  y_axis_name?: string;
  height?: number;
}

export interface AdminChartBlock {
  type: "chart";
  block_id?: string;
  config: AdminTimeseriesChart;
}

export interface AdminBannerBlock {
  type: "banner";
  block_id?: string;
  title?: string;
  description?: string;
  variant?: "default" | "alert" | "error";
}

export interface AdminCodeBlock {
  type: "code";
  block_id?: string;
  code: string;
  language?: "ts" | "tsx" | "jsonc" | "bash" | "css";
}

export interface AdminTabBlock {
  type: "tab";
  block_id?: string;
  panels: Array<{ label: string; blocks: AdminBlock[] }>;
  default_tab?: number;
}

export interface AdminEmptyBlock {
  type: "empty";
  block_id?: string;
  title: string;
  description?: string;
  command_line?: string;
  size?: "sm" | "base" | "lg";
  actions?: AdminActionElement[];
}

export interface AdminAccordionBlock {
  type: "accordion";
  block_id?: string;
  label: string;
  blocks: AdminBlock[];
  default_open?: boolean;
}

export type AdminBlock =
  | AdminHeaderBlock
  | AdminSectionBlock
  | AdminDividerBlock
  | AdminFieldsBlock
  | AdminTableBlock
  | AdminActionsBlock
  | AdminStatsBlock
  | AdminFormBlock
  | AdminImageBlock
  | AdminContextBlock
  | AdminColumnsBlock
  | AdminChartBlock
  | AdminBannerBlock
  | AdminCodeBlock
  | AdminTabBlock
  | AdminEmptyBlock
  | AdminAccordionBlock;

export interface AdminBlockResponse {
  blocks: AdminBlock[];
  toast?: {
    type: "success" | "error" | "info";
    message: string;
  };
  refresh?: true;
  navigate?: AdminNavigateTarget;
}

export type AdminInteraction =
  | { type: "page_load"; page: string; query?: AdminQuery }
  | {
      type: "block_action";
      page: string;
      action_id: string;
      block_id?: string;
      value?: unknown;
      query?: AdminQuery;
    }
  | {
      type: "form_submit";
      page: string;
      action_id: string;
      block_id?: string;
      values: Record<string, unknown>;
      query?: AdminQuery;
    };

export interface AdminBlockParseOptions {
  /** Page paths declared by the manifest. */
  pages: readonly string[] | Set<string>;
  /** Host allow-list for images. */
  allowedHosts?: readonly string[];
  unlimitedHosts?: boolean;
  /**
   * Literal destination policy (loopback, private ranges, link-local). The
   * renderer runs in the merchant browser, so the same policy used by
   * `httpFetch` must also apply to images and external links.
   */
  isHostDenied?: (hostname: string) => boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(path: string, message: string): never {
  throw new PluginBlockError(`${path}: ${message}`);
}

function boundedString(
  value: unknown,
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
  if (jsonByteLength(value) > maxLength) {
    fail(path, `must be at most ${maxLength} bytes`);
  }
  return value;
}

function requiredActionId(value: unknown, path: string): string {
  const actionId = boundedString(value, path, ADMIN_MAX_ACTION_ID, true)!;
  if (!ADMIN_ACTION_PATTERN.test(actionId)) {
    fail(path, "must look like an action id");
  }
  return actionId;
}

function optionalActionId(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  return requiredActionId(value, path);
}

/** Form field names double as submission keys and must be snake_case. */
function requiredFieldId(value: unknown, path: string): string {
  const id = requiredActionId(value, path);
  if (!ADMIN_SETTING_NAME.test(id)) {
    fail(path, "must be snake_case");
  }
  return id;
}

function parseCondition(value: unknown, path: string): AdminFormField["condition"] {
  if (value === undefined) return undefined;
  if (!isRecord(value)) fail(path, "must be an object");
  for (const key of Object.keys(value)) {
    if (key !== "field" && key !== "eq" && key !== "neq") {
      fail(`${path}.${key}`, "unknown field");
    }
  }
  const field = requiredFieldId(value.field, `${path}.field`);
  const hasEq = Object.prototype.hasOwnProperty.call(value, "eq");
  const hasNeq = Object.prototype.hasOwnProperty.call(value, "neq");
  if (hasEq === hasNeq) fail(path, "must set exactly one of eq or neq");
  return hasEq
    ? { field, eq: value.eq }
    : { field, neq: value.neq };
}

function parseOptions(
  value: unknown,
  path: string,
  max: number
): Array<{ label: string; value: string }> {
  if (!Array.isArray(value) || value.length === 0) {
    fail(path, "must be a non-empty array");
  }
  if (value.length > max) fail(path, `must have at most ${max} options`);
  const seen = new Set<string>();
  return value.map((raw, index) => {
    const itemPath = `${path}[${index}]`;
    if (!isRecord(raw)) fail(itemPath, "must be an object");
    const label = boundedString(raw.label, `${itemPath}.label`, 100, true)!;
    const optionValue = boundedString(
      raw.value,
      `${itemPath}.value`,
      200,
      true
    )!;
    if (seen.has(optionValue)) fail(`${itemPath}.value`, "must be unique");
    seen.add(optionValue);
    return { label, value: optionValue };
  });
}

function parseConfirm(value: unknown, path: string): AdminConfirmDialog | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) fail(path, "must be an object");
  for (const key of Object.keys(value)) {
    if (!["title", "text", "confirm", "deny", "style"].includes(key)) {
      fail(`${path}.${key}`, "unknown field");
    }
  }
  const style = value.style;
  if (style !== undefined && style !== "danger") {
    fail(`${path}.style`, "must be danger");
  }
  return {
    title: boundedString(value.title, `${path}.title`, 100, true)!,
    text: boundedString(value.text, `${path}.text`, 1_000, true)!,
    confirm: boundedString(value.confirm, `${path}.confirm`, 100, true)!,
    deny: boundedString(value.deny, `${path}.deny`, 100, true)!,
    ...(style !== undefined ? { style: "danger" as const } : {}),
  };
}

function assertPageTarget(
  target: unknown,
  path: string,
  options: AdminBlockParseOptions
): AdminNavigateTarget {
  if (!isRecord(target)) fail(path, "must be an object");
  const kind = target.kind;
  if (kind === "plugin-page") {
    const page = boundedString(target.path, `${path}.path`, ADMIN_MAX_PAGE_PATH, true)!;
    const pages = options.pages instanceof Set ? options.pages : new Set(options.pages);
    if (!pages.has(page)) {
      fail(`${path}.path`, "must be a declared plugin page");
    }
    return { kind, path: page };
  }
  if (kind === "external") {
    const url = boundedString(target.url, `${path}.url`, 2_000, true)!;
    assertHttpsUrl(url, `${path}.url`);
    assertHostNotDenied(url, `${path}.url`, options);
    return { kind, url };
  }
  fail(`${path}.kind`, "must be plugin-page or external");
}

function assertHostNotDenied(
  value: string,
  path: string,
  options: AdminBlockParseOptions
): void {
  if (!options.isHostDenied) return;
  if (options.isHostDenied(new URL(value).hostname)) {
    fail(path, "host is not allowed");
  }
}

function assertHttpsUrl(value: string, path: string): void {
  if (!isSafeBlockUrl(value) || !value.startsWith("https://")) {
    fail(path, "must be an HTTPS URL");
  }
  const url = new URL(value);
  if (url.username || url.password) {
    fail(path, "must not include credentials");
  }
}

function hostAllowed(hostname: string, options: AdminBlockParseOptions): boolean {
  if (options.unlimitedHosts) return true;
  for (const allowed of options.allowedHosts ?? []) {
    const normalized = allowed.toLowerCase();
    if (normalized.startsWith("*.")) {
      if (hostname.toLowerCase().endsWith(normalized.slice(1))) return true;
    } else if (hostname.toLowerCase() === normalized) {
      return true;
    }
  }
  return false;
}

function assertImageUrl(
  value: string,
  path: string,
  options: AdminBlockParseOptions
): void {
  assertHttpsUrl(value, path);
  const url = new URL(value);
  assertHostNotDenied(value, path, options);
  if (!hostAllowed(url.hostname, options)) {
    fail(path, "host is not allowed by the manifest");
  }
}

function parseInputElementFields(
  raw: Record<string, unknown>,
  path: string
): AdminInputElement {
  const type = raw.type;
  const actionId = requiredFieldId(raw.action_id, `${path}.action_id`);
  const label = boundedString(raw.label, `${path}.label`, 200, true)!;

  switch (type) {
    case "text_input": {
      return {
        type,
        action_id: actionId,
        label,
        ...(boundedString(raw.placeholder, `${path}.placeholder`, 200) !==
        undefined
          ? { placeholder: raw.placeholder as string }
          : {}),
        ...(boundedString(raw.initial_value, `${path}.initial_value`, 4_000) !==
        undefined
          ? { initial_value: raw.initial_value as string }
          : {}),
        ...(typeof raw.multiline === "boolean"
          ? { multiline: raw.multiline }
          : raw.multiline !== undefined
            ? fail(`${path}.multiline`, "must be a boolean")
            : {}),
      };
    }
    case "number_input": {
      const initial = raw.initial_value;
      if (
        initial !== undefined &&
        (typeof initial !== "number" || !Number.isFinite(initial))
      ) {
        fail(`${path}.initial_value`, "must be a finite number");
      }
      const min = raw.min;
      const max = raw.max;
      if (min !== undefined && (typeof min !== "number" || !Number.isFinite(min))) {
        fail(`${path}.min`, "must be a finite number");
      }
      if (max !== undefined && (typeof max !== "number" || !Number.isFinite(max))) {
        fail(`${path}.max`, "must be a finite number");
      }
      if (typeof min === "number" && typeof max === "number" && min > max) {
        fail(`${path}.min`, "must not exceed max");
      }
      return {
        type,
        action_id: actionId,
        label,
        ...(typeof initial === "number" ? { initial_value: initial } : {}),
        ...(typeof min === "number" ? { min } : {}),
        ...(typeof max === "number" ? { max } : {}),
      };
    }
    case "select":
    case "combobox":
    case "radio": {
      const options = parseOptions(raw.options, `${path}.options`, 100);
      const initial = boundedString(raw.initial_value, `${path}.initial_value`, 200);
      if (initial !== undefined && !options.some((option) => option.value === initial)) {
        fail(`${path}.initial_value`, "must match an option");
      }
      return {
        type,
        action_id: actionId,
        label,
        options,
        ...(initial !== undefined ? { initial_value: initial } : {}),
        ...(type === "combobox" &&
        boundedString(raw.placeholder, `${path}.placeholder`, 200) !== undefined
          ? { placeholder: raw.placeholder as string }
          : {}),
      };
    }
    case "toggle": {
      const initial = raw.initial_value;
      if (initial !== undefined && typeof initial !== "boolean") {
        fail(`${path}.initial_value`, "must be a boolean");
      }
      return {
        type,
        action_id: actionId,
        label,
        ...(boundedString(raw.description, `${path}.description`, 500) !==
        undefined
          ? { description: raw.description as string }
          : {}),
        ...(typeof initial === "boolean" ? { initial_value: initial } : {}),
      };
    }
    case "secret_input": {
      const hasValue = raw.has_value;
      if (hasValue !== undefined && typeof hasValue !== "boolean") {
        fail(`${path}.has_value`, "must be a boolean");
      }
      return {
        type,
        action_id: actionId,
        label,
        ...(boundedString(raw.placeholder, `${path}.placeholder`, 200) !==
        undefined
          ? { placeholder: raw.placeholder as string }
          : {}),
        ...(typeof hasValue === "boolean" ? { has_value: hasValue } : {}),
      };
    }
    case "checkbox": {
      const options = parseOptions(raw.options, `${path}.options`, 100);
      const rawInitial = raw.initial_value;
      if (rawInitial !== undefined && !Array.isArray(rawInitial)) {
        fail(`${path}.initial_value`, "must be an array");
      }
      const initial = (rawInitial ?? []) as unknown[];
      if (initial.some((entry) => typeof entry !== "string")) {
        fail(`${path}.initial_value`, "must contain strings");
      }
      const values = initial as string[];
      if (values.length > options.length) {
        fail(`${path}.initial_value`, "has too many entries");
      }
      if (values.some((entry) => !options.some((option) => option.value === entry))) {
        fail(`${path}.initial_value`, "must match options");
      }
      return { type, action_id: actionId, label, options, initial_value: values };
    }
    case "date_input": {
      return {
        type,
        action_id: actionId,
        label,
        ...(boundedString(raw.initial_value, `${path}.initial_value`, 40) !==
        undefined
          ? { initial_value: raw.initial_value as string }
          : {}),
        ...(boundedString(raw.placeholder, `${path}.placeholder`, 200) !==
        undefined
          ? { placeholder: raw.placeholder as string }
          : {}),
      };
    }
    default:
      fail(`${path}.type`, "unknown form field type");
  }
}

function parseInputElement(
  raw: Record<string, unknown>,
  path: string,
  counter: { nodes: number }
): AdminInputElement {
  counter.nodes += 1;
  if (counter.nodes > ADMIN_MAX_NODES) {
    fail(path, "contains too many nodes");
  }
  const required = raw.required;
  if (required !== undefined && typeof required !== "boolean") {
    fail(`${path}.required`, "must be a boolean");
  }
  const element = parseInputElementFields(raw, path);
  return typeof required === "boolean"
    ? { ...element, required }
    : element;
}

function parseActionElement(
  value: unknown,
  path: string,
  options: AdminBlockParseOptions,
  counter: { nodes: number }
): AdminActionElement {
  counter.nodes += 1;
  if (counter.nodes > ADMIN_MAX_NODES) {
    fail(path, "contains too many nodes");
  }
  if (!isRecord(value)) fail(path, "must be an object");
  const type = value.type;
  if (type === "button") {
    const style = value.style;
    if (
      style !== undefined &&
      style !== "primary" &&
      style !== "danger" &&
      style !== "secondary"
    ) {
      fail(`${path}.style`, "must be primary, danger or secondary");
    }
    return {
      type,
      action_id: requiredActionId(value.action_id, `${path}.action_id`),
      label: boundedString(value.label, `${path}.label`, 100, true)!,
      ...(style !== undefined ? { style } : {}),
      ...(value.value !== undefined ? { value: value.value } : {}),
      ...(parseConfirm(value.confirm, `${path}.confirm`) !== undefined
        ? { confirm: parseConfirm(value.confirm, `${path}.confirm`)! }
        : {}),
    };
  }
  if (type === "link") {
    const appearance = value.appearance;
    if (
      appearance !== undefined &&
      appearance !== "inline" &&
      appearance !== "primary" &&
      appearance !== "secondary"
    ) {
      fail(`${path}.appearance`, "is invalid");
    }
    return {
      type,
      label: boundedString(value.label, `${path}.label`, 100, true)!,
      target: assertPageTarget(value.target, `${path}.target`, options),
      ...(appearance !== undefined ? { appearance } : {}),
    };
  }
  if (type === "menu") {
    const items = parseOptions(value.items, `${path}.items`, 50).map((item) => ({
      label: item.label,
      value: item.value,
    }));
    const style = value.style;
    if (style !== undefined && style !== "primary" && style !== "secondary") {
      fail(`${path}.style`, "must be primary or secondary");
    }
    return {
      type,
      action_id: requiredActionId(value.action_id, `${path}.action_id`),
      label: boundedString(value.label, `${path}.label`, 100, true)!,
      items,
      ...(style !== undefined ? { style } : {}),
    };
  }
  fail(`${path}.type`, "must be button, link or menu");
}

function parseBlock(
  value: unknown,
  path: string,
  options: AdminBlockParseOptions,
  depth: number,
  counter: { nodes: number }
): AdminBlock {
  if (depth > ADMIN_MAX_DEPTH) fail(path, "is nested too deeply");
  if (!isRecord(value)) fail(path, "must be an object");
  counter.nodes += 1;
  if (counter.nodes > ADMIN_MAX_NODES) {
    fail(path, "contains too many nodes");
  }
  const type = value.type;
  const blockId = optionalActionId(value.block_id, `${path}.block_id`);

  switch (type) {
    case "header":
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        text: boundedString(value.text, `${path}.text`, ADMIN_MAX_STRING_BYTES, true)!,
      };
    case "section":
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        text: boundedString(value.text, `${path}.text`, ADMIN_MAX_STRING_BYTES, true)!,
        ...(value.accessory !== undefined
          ? {
              accessory: parseActionElement(
                value.accessory,
                `${path}.accessory`,
                options,
                counter
              ),
            }
          : {}),
      };
    case "divider":
      return { type, ...(blockId ? { block_id: blockId } : {}) };
    case "fields": {
      if (!Array.isArray(value.fields)) fail(`${path}.fields`, "must be an array");
      if (value.fields.length > 50) {
        fail(`${path}.fields`, "must have at most 50 entries");
      }
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        fields: value.fields.map((raw, index) => {
          const itemPath = `${path}.fields[${index}]`;
          if (!isRecord(raw)) fail(itemPath, "must be an object");
          return {
            label: boundedString(raw.label, `${itemPath}.label`, 100, true)!,
            value: boundedString(raw.value, `${itemPath}.value`, 2_000, true)!,
          };
        }),
      };
    }
    case "table": {
      if (!Array.isArray(value.columns) || value.columns.length === 0) {
        fail(`${path}.columns`, "must be a non-empty array");
      }
      if (value.columns.length > ADMIN_MAX_TABLE_COLUMNS) {
        fail(`${path}.columns`, `must have at most ${ADMIN_MAX_TABLE_COLUMNS} columns`);
      }
      const columns = value.columns.map((raw, index) => {
        const itemPath = `${path}.columns[${index}]`;
        if (!isRecord(raw)) fail(itemPath, "must be an object");
        const format = raw.format;
        if (
          format !== undefined &&
          !["text", "badge", "relative_time", "number", "code", "element"].includes(
            format as string
          )
        ) {
          fail(`${itemPath}.format`, "is invalid");
        }
        const key = boundedString(raw.key, `${itemPath}.key`, 64, true)!;
        if (!ADMIN_SETTING_NAME.test(key)) {
          fail(`${itemPath}.key`, "must be snake_case");
        }
        return {
          key,
          label:
            boundedString(raw.label, `${itemPath}.label`, 100) ?? "",
          ...(format !== undefined ? { format: format as never } : {}),
          ...(typeof raw.sortable === "boolean"
            ? { sortable: raw.sortable }
            : raw.sortable !== undefined
              ? fail(`${itemPath}.sortable`, "must be a boolean")
              : {}),
        };
      });
      if (new Set(columns.map((column) => column.key)).size !== columns.length) {
        fail(`${path}.columns`, "keys must be unique");
      }
      if (!Array.isArray(value.rows)) fail(`${path}.rows`, "must be an array");
      if (value.rows.length > ADMIN_MAX_TABLE_ROWS) {
        fail(`${path}.rows`, `must have at most ${ADMIN_MAX_TABLE_ROWS} rows`);
      }
      const rows = value.rows.map((raw, index) => {
        const itemPath = `${path}.rows[${index}]`;
        if (!isRecord(raw)) fail(itemPath, "must be an object");
        const row: Record<string, unknown> = {};
        for (const column of columns) {
          const cell = raw[column.key];
          if (cell === undefined) continue;
          if (column.format === "element") {
            row[column.key] = parseActionElement(
              cell,
              `${itemPath}.${column.key}`,
              options,
              counter
            );
          } else if (
            typeof cell === "string" ||
            typeof cell === "number" ||
            typeof cell === "boolean" ||
            cell === null
          ) {
            row[column.key] = cell;
          } else {
            fail(`${itemPath}.${column.key}`, "must be a scalar value");
          }
        }
        return row;
      });
      const nextCursor = boundedString(value.next_cursor, `${path}.next_cursor`, 500);
      const pageActionId = optionalActionId(
        value.page_action_id,
        `${path}.page_action_id`
      );
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        columns,
        rows,
        ...(nextCursor !== undefined ? { next_cursor: nextCursor } : {}),
        ...(pageActionId !== undefined ? { page_action_id: pageActionId } : {}),
        ...(boundedString(value.empty_text, `${path}.empty_text`, 200) !== undefined
          ? { empty_text: value.empty_text as string }
          : {}),
      };
    }
    case "actions": {
      if (!Array.isArray(value.elements)) {
        fail(`${path}.elements`, "must be an array");
      }
      if (value.elements.length > 20) {
        fail(`${path}.elements`, "must have at most 20 elements");
      }
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        elements: value.elements.map((raw, index) =>
          parseActionElement(
            raw,
            `${path}.elements[${index}]`,
            options,
            counter
          )
        ),
      };
    }
    case "stats": {
      if (!Array.isArray(value.items) || value.items.length === 0) {
        fail(`${path}.items`, "must be a non-empty array");
      }
      if (value.items.length > 20) {
        fail(`${path}.items`, "must have at most 20 items");
      }
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        items: value.items.map((raw, index) => {
          const itemPath = `${path}.items[${index}]`;
          if (!isRecord(raw)) fail(itemPath, "must be an object");
          if (
            typeof raw.value !== "string" &&
            typeof raw.value !== "number"
          ) {
            fail(`${itemPath}.value`, "must be a string or number");
          }
          const trend = raw.trend;
          if (
            trend !== undefined &&
            trend !== "up" &&
            trend !== "down" &&
            trend !== "neutral"
          ) {
            fail(`${itemPath}.trend`, "is invalid");
          }
          return {
            label: boundedString(raw.label, `${itemPath}.label`, 100, true)!,
            value: raw.value,
            ...(boundedString(raw.description, `${itemPath}.description`, 300) !==
            undefined
              ? { description: raw.description as string }
              : {}),
            ...(trend !== undefined ? { trend } : {}),
          };
        }),
      };
    }
    case "form": {
      if (!Array.isArray(value.fields) || value.fields.length === 0) {
        fail(`${path}.fields`, "must be a non-empty array");
      }
      if (value.fields.length > ADMIN_MAX_FORM_FIELDS) {
        fail(`${path}.fields`, `must have at most ${ADMIN_MAX_FORM_FIELDS} fields`);
      }
      const fields = value.fields.map((raw, index) => {
        const itemPath = `${path}.fields[${index}]`;
        if (!isRecord(raw)) fail(itemPath, "must be an object");
        const element = parseInputElement(raw, itemPath, counter);
        return {
          ...element,
          ...(parseCondition(raw.condition, `${itemPath}.condition`) !== undefined
            ? { condition: parseCondition(raw.condition, `${itemPath}.condition`) }
            : {}),
        } as AdminFormField;
      });
      if (new Set(fields.map((field) => field.action_id)).size !== fields.length) {
        fail(`${path}.fields`, "action ids must be unique");
      }
      const fieldIds = new Set(fields.map((field) => field.action_id));
      for (const field of fields) {
        if (field.condition && !fieldIds.has(field.condition.field)) {
          fail(
            `${path}.fields`,
            `condition references unknown field ${field.condition.field}`
          );
        }
      }
      if (!isRecord(value.submit)) fail(`${path}.submit`, "must be an object");
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        fields,
        submit: {
          label: boundedString(value.submit.label, `${path}.submit.label`, 100, true)!,
          action_id: requiredActionId(
            value.submit.action_id,
            `${path}.submit.action_id`
          ),
        },
      };
    }
    case "image": {
      const url = boundedString(value.url, `${path}.url`, 2_000, true)!;
      assertImageUrl(url, `${path}.url`, options);
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        url,
        alt: boundedString(value.alt, `${path}.alt`, 300, true)!,
        ...(boundedString(value.title, `${path}.title`, 200) !== undefined
          ? { title: value.title as string }
          : {}),
      };
    }
    case "context":
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        text: boundedString(value.text, `${path}.text`, 2_000, true)!,
      };
    case "columns": {
      if (!Array.isArray(value.columns) || value.columns.length === 0) {
        fail(`${path}.columns`, "must be a non-empty array");
      }
      if (value.columns.length > 4) {
        fail(`${path}.columns`, "must have at most 4 columns");
      }
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        columns: value.columns.map((raw, index) => {
          if (!Array.isArray(raw)) fail(`${path}.columns[${index}]`, "must be an array");
          if (raw.length > 50) {
            fail(`${path}.columns[${index}]`, "must have at most 50 blocks");
          }
          return raw.map((block, blockIndex) =>
            parseBlock(
              block,
              `${path}.columns[${index}][${blockIndex}]`,
              options,
              depth + 1,
              counter
            )
          );
        }),
      };
    }
    case "chart": {
      if (!isRecord(value.config)) fail(`${path}.config`, "must be an object");
      const config = value.config;
      if (config.chart_type !== "timeseries") {
        fail(`${path}.config.chart_type`, "must be timeseries");
      }
      const style = config.style;
      if (style !== undefined && style !== "line" && style !== "bar") {
        fail(`${path}.config.style`, "must be line or bar");
      }
      if (!Array.isArray(config.series) || config.series.length === 0) {
        fail(`${path}.config.series`, "must be a non-empty array");
      }
      if (config.series.length > 20) {
        fail(`${path}.config.series`, "must have at most 20 series");
      }
      const series = config.series.map((raw, index) => {
        const itemPath = `${path}.config.series[${index}]`;
        if (!isRecord(raw)) fail(itemPath, "must be an object");
        if (!Array.isArray(raw.data) || raw.data.length === 0) {
          fail(`${itemPath}.data`, "must be a non-empty array");
        }
        if (raw.data.length > ADMIN_MAX_CHART_POINTS) {
          fail(`${itemPath}.data`, `must have at most ${ADMIN_MAX_CHART_POINTS} points`);
        }
        const data = raw.data.map((point, pointIndex) => {
          if (
            !Array.isArray(point) ||
            point.length !== 2 ||
            typeof point[0] !== "number" ||
            !Number.isFinite(point[0]) ||
            typeof point[1] !== "number" ||
            !Number.isFinite(point[1])
          ) {
            fail(`${itemPath}.data[${pointIndex}]`, "must be [timestamp, value]");
          }
          return [point[0], point[1]] as [number, number];
        });
        const color = boundedString(raw.color, `${itemPath}.color`, 20);
        if (color !== undefined && !/^#[0-9a-f]{6}$/i.test(color)) {
          fail(`${itemPath}.color`, "must be a hex color");
        }
        return {
          name: boundedString(raw.name, `${itemPath}.name`, 100, true)!,
          data,
          ...(color !== undefined ? { color } : {}),
        };
      });
      const height = config.height;
      if (
        height !== undefined &&
        (typeof height !== "number" ||
          !Number.isInteger(height) ||
          height < 120 ||
          height > 800)
      ) {
        fail(`${path}.config.height`, "must be an integer between 120 and 800");
      }
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        config: {
          chart_type: "timeseries",
          ...(style !== undefined ? { style } : {}),
          series,
          ...(boundedString(config.x_axis_name, `${path}.config.x_axis_name`, 100) !==
          undefined
            ? { x_axis_name: config.x_axis_name as string }
            : {}),
          ...(boundedString(config.y_axis_name, `${path}.config.y_axis_name`, 100) !==
          undefined
            ? { y_axis_name: config.y_axis_name as string }
            : {}),
          ...(typeof height === "number" ? { height } : {}),
        },
      };
    }
    case "banner": {
      const variant = value.variant;
      if (
        variant !== undefined &&
        variant !== "default" &&
        variant !== "alert" &&
        variant !== "error"
      ) {
        fail(`${path}.variant`, "is invalid");
      }
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        ...(boundedString(value.title, `${path}.title`, 200) !== undefined
          ? { title: value.title as string }
          : {}),
        ...(boundedString(value.description, `${path}.description`, 2_000) !==
        undefined
          ? { description: value.description as string }
          : {}),
        ...(variant !== undefined ? { variant } : {}),
      };
    }
    case "code": {
      const language = value.language;
      if (language !== undefined && !CODE_LANGUAGES.has(language as string)) {
        fail(`${path}.language`, "is invalid");
      }
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        code: boundedString(value.code, `${path}.code`, ADMIN_MAX_STRING_BYTES, true)!,
        ...(language !== undefined ? { language: language as never } : {}),
      };
    }
    case "tab": {
      if (!Array.isArray(value.panels) || value.panels.length === 0) {
        fail(`${path}.panels`, "must be a non-empty array");
      }
      if (value.panels.length > 20) {
        fail(`${path}.panels`, "must have at most 20 panels");
      }
      const panels = value.panels.map((raw, index) => {
        const itemPath = `${path}.panels[${index}]`;
        if (!isRecord(raw)) fail(itemPath, "must be an object");
        if (!Array.isArray(raw.blocks)) fail(`${itemPath}.blocks`, "must be an array");
        if (raw.blocks.length > 50) {
          fail(`${itemPath}.blocks`, "must have at most 50 blocks");
        }
        return {
          label: boundedString(raw.label, `${itemPath}.label`, 100, true)!,
          blocks: raw.blocks.map((block, blockIndex) =>
            parseBlock(
              block,
              `${itemPath}.blocks[${blockIndex}]`,
              options,
              depth + 1,
              counter
            )
          ),
        };
      });
      const defaultTab = value.default_tab;
      if (
        defaultTab !== undefined &&
        (typeof defaultTab !== "number" ||
          !Number.isInteger(defaultTab) ||
          defaultTab < 0 ||
          defaultTab >= panels.length)
      ) {
        fail(`${path}.default_tab`, "must point at a panel");
      }
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        panels,
        ...(typeof defaultTab === "number" ? { default_tab: defaultTab } : {}),
      };
    }
    case "empty": {
      const size = value.size;
      if (size !== undefined && size !== "sm" && size !== "base" && size !== "lg") {
        fail(`${path}.size`, "is invalid");
      }
      const actions = value.actions;
      if (actions !== undefined && !Array.isArray(actions)) {
        fail(`${path}.actions`, "must be an array");
      }
      if (Array.isArray(actions) && actions.length > 10) {
        fail(`${path}.actions`, "must have at most 10 actions");
      }
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        title: boundedString(value.title, `${path}.title`, 200, true)!,
        ...(boundedString(value.description, `${path}.description`, 1_000) !==
        undefined
          ? { description: value.description as string }
          : {}),
        ...(boundedString(value.command_line, `${path}.command_line`, 500) !==
        undefined
          ? { command_line: value.command_line as string }
          : {}),
        ...(size !== undefined ? { size } : {}),
        ...(Array.isArray(actions)
          ? {
              actions: actions.map((action, index) =>
                parseActionElement(
                  action,
                  `${path}.actions[${index}]`,
                  options,
                  counter
                )
              ),
            }
          : {}),
      };
    }
    case "accordion": {
      if (!Array.isArray(value.blocks)) fail(`${path}.blocks`, "must be an array");
      if (value.blocks.length > 50) {
        fail(`${path}.blocks`, "must have at most 50 blocks");
      }
      const defaultOpen = value.default_open;
      if (defaultOpen !== undefined && typeof defaultOpen !== "boolean") {
        fail(`${path}.default_open`, "must be a boolean");
      }
      return {
        type,
        ...(blockId ? { block_id: blockId } : {}),
        label: boundedString(value.label, `${path}.label`, 200, true)!,
        blocks: value.blocks.map((block, index) =>
          parseBlock(block, `${path}.blocks[${index}]`, options, depth + 1, counter)
        ),
        ...(typeof defaultOpen === "boolean" ? { default_open: defaultOpen } : {}),
      };
    }
    default:
      fail(`${path}.type`, "unknown block type");
  }
}

/** Parses the manifest's `admin.pages`. */
export function parseAdminPages(input: unknown): AdminPageDefinition[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) fail("pages", "must be an array");
  if (input.length > ADMIN_MAX_PAGES) {
    fail("pages", `must have at most ${ADMIN_MAX_PAGES} entries`);
  }
  const seen = new Set<string>();
  return input.map((raw, index) => {
    const path = `pages[${index}]`;
    if (!isRecord(raw)) fail(path, "must be an object");
    for (const key of Object.keys(raw)) {
      if (!["path", "label", "icon"].includes(key)) {
        fail(`${path}.${key}`, "unknown field");
      }
    }
    const pagePath = boundedString(raw.path, `${path}.path`, ADMIN_MAX_PAGE_PATH, true)!;
    if (!ADMIN_PAGE_PATTERN.test(pagePath)) {
      fail(`${path}.path`, "must look like a slug");
    }
    if (seen.has(pagePath)) fail(`${path}.path`, "must be unique");
    seen.add(pagePath);
    const label = boundedString(raw.label, `${path}.label`, 100, true)!;
    const icon = boundedString(raw.icon, `${path}.icon`, 50);
    if (icon !== undefined && !/^[a-z0-9-]+$/.test(icon)) {
      fail(`${path}.icon`, "must look like an icon name");
    }
    return { path: pagePath, label, ...(icon !== undefined ? { icon } : {}) };
  });
}

/** Parses a page/action response from a sandboxed plugin. */
export function parseAdminBlockResponse(
  input: unknown,
  options: AdminBlockParseOptions
): AdminBlockResponse {
  const serialized = JSON.stringify(input);
  if (jsonByteLength(serialized) > ADMIN_MAX_RESPONSE_BYTES) {
    fail("response", `must be at most ${ADMIN_MAX_RESPONSE_BYTES} bytes`);
  }
  if (!isRecord(input)) fail("response", "must be an object");
  if (!Array.isArray(input.blocks)) fail("response.blocks", "must be an array");
  if (input.blocks.length > 500) {
    fail("response.blocks", "must have at most 500 blocks");
  }
  const counter = { nodes: 0 };
  const blocks = input.blocks.map((block, index) =>
    parseBlock(block, `blocks[${index}]`, options, 0, counter)
  );

  let toast: AdminBlockResponse["toast"];
  if (input.toast !== undefined) {
    if (!isRecord(input.toast)) fail("toast", "must be an object");
    if (
      input.toast.type !== "success" &&
      input.toast.type !== "error" &&
      input.toast.type !== "info"
    ) {
      fail("toast.type", "is invalid");
    }
    toast = {
      type: input.toast.type,
      message: boundedString(input.toast.message, "toast.message", 500, true)!,
    };
  }

  if (input.refresh !== undefined && input.refresh !== true) {
    fail("refresh", "must be true");
  }

  let navigate: AdminNavigateTarget | undefined;
  if (input.navigate !== undefined) {
    navigate = assertPageTarget(input.navigate, "navigate", options);
  }

  return {
    blocks,
    ...(toast ? { toast } : {}),
    ...(input.refresh === true ? { refresh: true } : {}),
    ...(navigate ? { navigate } : {}),
  };
}

const ADMIN_MAX_INTERACTION_BYTES = 64 * 1024;
const ADMIN_MAX_VALUE_BYTES = 32 * 1024;
const ADMIN_MAX_QUERY_BYTES = 4 * 1024;
const ADMIN_MAX_FILTERS = 50;

function serializedSize(value: unknown): number | null {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return null;
    return jsonByteLength(serialized);
  } catch {
    return null;
  }
}

function parseAdminQuery(value: unknown): AdminQuery | undefined {
  if (value === undefined || value === null) return undefined;
  const size = serializedSize(value);
  if (size === null || size > ADMIN_MAX_QUERY_BYTES) {
    fail("query", `must be JSON of at most ${ADMIN_MAX_QUERY_BYTES} bytes`);
  }
  if (!isRecord(value)) fail("query", "must be an object");
  for (const key of Object.keys(value)) {
    if (!["cursor", "sort", "direction", "filters"].includes(key)) {
      fail(`query.${key}`, "unknown field");
    }
  }
  const query: AdminQuery = {};
  const cursor = boundedString(value.cursor, "query.cursor", 500);
  if (cursor !== undefined) query.cursor = cursor;
  const sort = boundedString(value.sort, "query.sort", 100);
  if (sort !== undefined) query.sort = sort;
  if (value.direction !== undefined) {
    if (value.direction !== "asc" && value.direction !== "desc") {
      fail("query.direction", "must be asc or desc");
    }
    query.direction = value.direction;
  }
  if (value.filters !== undefined) {
    if (!isRecord(value.filters)) fail("query.filters", "must be an object");
    const entries = Object.entries(value.filters);
    if (entries.length > ADMIN_MAX_FILTERS) {
      fail("query.filters", `must have at most ${ADMIN_MAX_FILTERS} entries`);
    }
    const filters: Record<string, string | number | boolean> = {};
    for (const [key, raw] of entries) {
      if (!ADMIN_SETTING_NAME.test(key)) {
        fail(`query.filters.${key}`, "must be snake_case");
      }
      if (
        typeof raw !== "string" &&
        typeof raw !== "number" &&
        typeof raw !== "boolean"
      ) {
        fail(`query.filters.${key}`, "must be a scalar value");
      }
      if (typeof raw === "string" && raw.length > 500) {
        fail(`query.filters.${key}`, "must be at most 500 characters");
      }
      filters[key] = raw;
    }
    query.filters = filters;
  }
  return query;
}

/**
 * Validates a page/action request before it crosses the kernel RPC boundary.
 * The size limits are enforced on the serialized payload, so a deeply nested
 * value cannot bypass the body cap after the route's streaming check.
 */
export function parseAdminInteraction(
  input: unknown,
  options: Pick<AdminBlockParseOptions, "pages"> = { pages: [] }
): AdminInteraction {
  const size = serializedSize(input);
  if (size === null || size > ADMIN_MAX_INTERACTION_BYTES) {
    fail("interaction", `must be JSON of at most ${ADMIN_MAX_INTERACTION_BYTES} bytes`);
  }
  if (!isRecord(input)) fail("interaction", "must be an object");
  const type = input.type;
  if (
    type !== "page_load" &&
    type !== "block_action" &&
    type !== "form_submit"
  ) {
    fail("interaction.type", "must be page_load, block_action or form_submit");
  }
  const page = boundedString(input.page, "page", ADMIN_MAX_PAGE_PATH, true)!;
  if (!ADMIN_PAGE_PATTERN.test(page)) fail("page", "must look like a slug");
  const declared =
    options.pages instanceof Set ? options.pages : new Set(options.pages);
  if (declared.size > 0 && !declared.has(page)) {
    fail("page", "must be a declared plugin page");
  }
  const query = parseAdminQuery(input.query);
  const allowedKeys =
    type === "page_load"
      ? ["type", "page", "query"]
      : type === "block_action"
        ? ["type", "page", "action_id", "block_id", "value", "query"]
        : ["type", "page", "action_id", "block_id", "values", "query"];
  for (const key of Object.keys(input)) {
    if (!allowedKeys.includes(key)) fail(`interaction.${key}`, "unknown field");
  }

  if (type === "page_load") {
    return {
      type,
      page,
      ...(query ? { query } : {}),
    };
  }

  const actionId = requiredActionId(input.action_id, "action_id");
  const blockId = optionalActionId(input.block_id, "block_id");
  if (type === "block_action") {
    const valueSize = serializedSize(input.value);
    if (valueSize !== null && valueSize > ADMIN_MAX_VALUE_BYTES) {
      fail("value", `must be JSON of at most ${ADMIN_MAX_VALUE_BYTES} bytes`);
    }
    return {
      type,
      page,
      action_id: actionId,
      ...(blockId ? { block_id: blockId } : {}),
      ...(input.value !== undefined ? { value: input.value } : {}),
      ...(query ? { query } : {}),
    };
  }

  if (!isRecord(input.values)) fail("values", "must be an object");
  const valuesSize = serializedSize(input.values);
  if (valuesSize === null || valuesSize > ADMIN_MAX_VALUE_BYTES) {
    fail("values", `must be JSON of at most ${ADMIN_MAX_VALUE_BYTES} bytes`);
  }
  return {
    type,
    page,
    action_id: actionId,
    ...(blockId ? { block_id: blockId } : {}),
    values: input.values,
    ...(query ? { query } : {}),
  };
}
