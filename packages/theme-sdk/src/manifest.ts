import { isValidSemverRange, parseResourceLimits } from "@edgecart/infra";
import {
  THEME_CAPABILITIES,
  THEME_KIND,
  THEME_LAYOUT_TEMPLATE,
  THEME_PAGE_TYPES,
  THEME_RUNTIMES,
  THEME_SCHEMA_VERSION,
  type ThemeCapability,
  type ThemeRuntime,
  type ThemeTemplateKey,
} from "./constants";
import { ThemeManifestError } from "./errors";
import {
  parseThemeSettingsSchema,
  type ThemeSettingField,
} from "./settings";

const TOP_LEVEL = new Set([
  "schemaVersion",
  "kind",
  "id",
  "name",
  "version",
  "description",
  "license",
  "publisher",
  "engines",
  "runtime",
  "extends",
  "capabilities",
  "allowedHosts",
  "settings",
  "templates",
  "slots",
  "assets",
  "preview",
  "limits",
]);
const ID_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/;
const SLOT_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/;
const SEMVER =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const TEMPLATE_KEYS = new Set<string>([
  ...THEME_PAGE_TYPES,
  THEME_LAYOUT_TEMPLATE,
]);

export interface ThemeManifest {
  schemaVersion: 1;
  kind: "theme";
  id: string;
  name: string;
  version: string;
  description?: string;
  license?: string;
  publisher?: { id: string; name: string; url?: string };
  engines: { edgecart: string };
  runtime: ThemeRuntime;
  extends?: string;
  capabilities: ThemeCapability[];
  allowedHosts: string[];
  settings: ThemeSettingField[];
  templates: ThemeTemplateKey[];
  slots: string[];
  assets: { css: string; js: null };
  preview?: string;
  limits?: { cpuMs?: number; subRequests?: number; wallMs?: number };
}

function fail(field: string, message: string): never {
  throw new ThemeManifestError(`${field}: ${message}`);
}

function string(value: unknown, field: string, max = 200): string {
  if (typeof value !== "string" || value.length === 0) {
    fail(field, "must be a non-empty string");
  }
  if (value.length > max) fail(field, `must be at most ${max} characters`);
  return value;
}

function optionalHttpUrl(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  const text = string(value, field, 500);
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    fail(field, "must be an absolute URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    fail(field, "must use http or https");
  }
  return text;
}

export function parseThemeManifest(input: unknown): ThemeManifest {
  if (
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input)
  ) {
    fail("manifest", "must be an object");
  }
  const raw = input as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL.has(key)) fail(key, "unknown theme field");
  }
  if (raw.schemaVersion !== THEME_SCHEMA_VERSION) {
    fail("schemaVersion", "must be 1");
  }
  if (raw.kind !== THEME_KIND) fail("kind", "must be theme");
  const id = string(raw.id, "id", 128);
  if (!ID_PATTERN.test(id)) fail("id", "must look like publisher.slug");
  const name = string(raw.name, "name", 100);
  const version = string(raw.version, "version", 64);
  if (!SEMVER.test(version)) fail("version", "must be SemVer");

  const engines = raw.engines;
  if (
    typeof engines !== "object" ||
    engines === null ||
    Array.isArray(engines)
  ) {
    fail("engines", "must be an object");
  }
  const edgecart = (engines as Record<string, unknown>).edgecart;
  if (typeof edgecart !== "string" || !isValidSemverRange(edgecart)) {
    fail("engines.edgecart", "must be a valid SemVer range");
  }

  const runtime = raw.runtime;
  if (!(THEME_RUNTIMES as readonly string[]).includes(runtime as string)) {
    fail("runtime", `must be one of ${THEME_RUNTIMES.join(", ")}`);
  }

  const capabilities =
    raw.capabilities === undefined ? [] : raw.capabilities;
  if (!Array.isArray(capabilities)) fail("capabilities", "must be an array");
  for (const capability of capabilities) {
    if (
      !(THEME_CAPABILITIES as readonly string[]).includes(
        capability as string
      )
    ) {
      fail("capabilities", `unknown capability ${String(capability)}`);
    }
  }
  if (runtime === "declarative" && capabilities.length > 0) {
    fail(
      "capabilities",
      "declarative themes cannot declare runtime capabilities"
    );
  }

  const allowedHosts =
    raw.allowedHosts === undefined ? [] : raw.allowedHosts;
  if (
    !Array.isArray(allowedHosts) ||
    allowedHosts.some((host) => typeof host !== "string")
  ) {
    fail("allowedHosts", "must be an array of strings");
  }
  if (runtime === "declarative" && allowedHosts.length > 0) {
    fail("allowedHosts", "declarative themes cannot declare hosts");
  }

  const settings =
    raw.settings === undefined
      ? []
      : parseThemeSettingsSchema(raw.settings);

  const templates = raw.templates;
  if (!Array.isArray(templates) || templates.length === 0) {
    fail("templates", "must be a non-empty array");
  }
  const templateKeys: ThemeTemplateKey[] = [];
  for (const key of templates) {
    if (typeof key !== "string" || !TEMPLATE_KEYS.has(key)) {
      fail("templates", `unknown template ${String(key)}`);
    }
    templateKeys.push(key as ThemeTemplateKey);
  }
  if (new Set(templateKeys).size !== templateKeys.length) {
    fail("templates", "must be unique");
  }

  const slots = raw.slots === undefined ? [] : raw.slots;
  if (!Array.isArray(slots)) fail("slots", "must be an array");
  for (const slot of slots) {
    if (typeof slot !== "string" || !SLOT_PATTERN.test(slot)) {
      fail("slots", `invalid slot ${String(slot)}`);
    }
  }

  const assets = raw.assets;
  if (
    typeof assets !== "object" ||
    assets === null ||
    Array.isArray(assets)
  ) {
    fail("assets", "must be an object");
  }
  const css = (assets as Record<string, unknown>).css;
  if (
    typeof css !== "string" ||
    !css.startsWith("assets/") ||
    !css.endsWith(".css")
  ) {
    fail("assets.css", "must be an assets/*.css path");
  }
  const js = (assets as Record<string, unknown>).js;
  if (js !== null && js !== undefined) {
    fail("assets.js", "must be null in theme schema v1");
  }

  const preview = raw.preview;
  if (
    preview !== undefined &&
    (typeof preview !== "string" ||
      !/^[A-Za-z0-9_./-]+\.(png|jpg|jpeg|webp|avif)$/i.test(preview))
  ) {
    fail("preview", "must be an image path");
  }

  const limits = parseResourceLimits(raw.limits, {
    cpuMs: [1, 100],
    subRequests: [0, 50],
    wallMs: [1, 5000],
  });

  const publisher = raw.publisher;
  let normalizedPublisher: ThemeManifest["publisher"];
  if (publisher !== undefined) {
    if (
      typeof publisher !== "object" ||
      publisher === null ||
      Array.isArray(publisher)
    ) {
      fail("publisher", "must be an object");
    }
    const p = publisher as Record<string, unknown>;
    normalizedPublisher = {
      id: string(p.id, "publisher.id", 64),
      name: string(p.name, "publisher.name", 100),
      ...(p.url === undefined
        ? {}
        : { url: optionalHttpUrl(p.url, "publisher.url")! }),
    };
  }

  return {
    schemaVersion: 1,
    kind: "theme",
    id,
    name,
    version,
    ...(raw.description === undefined
      ? {}
      : { description: string(raw.description, "description", 280) }),
    ...(raw.license === undefined
      ? {}
      : { license: string(raw.license, "license", 128) }),
    ...(normalizedPublisher ? { publisher: normalizedPublisher } : {}),
    engines: { edgecart },
    runtime: runtime as ThemeRuntime,
    ...(raw.extends === undefined
      ? {}
      : { extends: string(raw.extends, "extends", 128) }),
    capabilities: capabilities as ThemeCapability[],
    allowedHosts: allowedHosts as string[],
    settings,
    templates: templateKeys,
    slots: slots as string[],
    assets: { css, js: null },
    ...(preview === undefined ? {} : { preview }),
    ...(Object.keys(limits).length > 0 ? { limits } : {}),
  };
}
