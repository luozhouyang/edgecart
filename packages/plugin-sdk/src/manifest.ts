import { isValidSemverRange } from "./semver.ts";

export const PLUGIN_MANIFEST_SCHEMA_VERSION = 1 as const;
export const PLUGIN_API_VERSION = 1 as const;

export const PLUGIN_RUNTIMES = ["sandboxed", "native"] as const;
export type PluginRuntime = (typeof PLUGIN_RUNTIMES)[number];

export const PLUGIN_CAPABILITIES = [
  "catalog:read",
  "catalog:write",
  "cart:read",
  "cart:write",
  "checkout:read",
  "checkout:validate",
  "orders:read",
  "orders:write",
  "customers:read",
  "customers:pii",
  "discounts:propose",
  "shipping:rates:propose",
  "payments:read",
  "payments:charge",
  "inventory:read",
  "inventory:write",
  "email:send",
  "network:request",
  "network:request:unrestricted",
  "storage",
  "settings",
  "admin:ui",
  "storefront:ui",
  "hooks.policy:register",
  "webhooks:receive",
  "jobs:schedule",
] as const;
export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number];

export const PLUGIN_HOOK_DEFINITIONS = {
  "product:beforeRender": { kind: "filter", budgetMs: 20, failure: "open" },
  "cart:beforeAddLine": { kind: "filter", budgetMs: 20, failure: "open" },
  "cart:beforeUpdateLine": { kind: "filter", budgetMs: 20, failure: "open" },
  "cart:calculate": { kind: "filter", budgetMs: 50, failure: "closed" },
  "discount:validate": { kind: "policy", budgetMs: 20, failure: "closed" },
  "shipping:rates": { kind: "provider", budgetMs: 100, failure: "open" },
  "checkout:validate": { kind: "policy", budgetMs: 50, failure: "closed" },
  "checkout:beforeComplete": {
    kind: "policy",
    budgetMs: 50,
    failure: "closed",
  },
  "order:beforeCreate": { kind: "filter", budgetMs: 50, failure: "closed" },
  "order:created": { kind: "action", failure: "retry" },
  "order:paid": { kind: "action", failure: "retry" },
  "order:fulfilled": { kind: "action", failure: "retry" },
  "order:cancelled": { kind: "action", failure: "retry" },
  "refund:created": { kind: "action", failure: "retry" },
  "plugin:install": { kind: "lifecycle", failure: "closed" },
  "plugin:activate": { kind: "lifecycle", failure: "closed" },
  "plugin:deactivate": { kind: "lifecycle", failure: "closed" },
  "plugin:uninstall": { kind: "lifecycle", failure: "closed" },
  "plugin:upgrade": { kind: "lifecycle", failure: "closed" },
  "storefront:slot": { kind: "ui", failure: "omit" },
  "storefront:action": { kind: "filter", budgetMs: 50, failure: "closed" },
  "admin:interaction": { kind: "admin", budgetMs: 500, failure: "open" },
  "admin:order-panel": { kind: "ui", failure: "omit" },
} as const;

export type PluginHook = keyof typeof PLUGIN_HOOK_DEFINITIONS;
export type PluginHookKind =
  (typeof PLUGIN_HOOK_DEFINITIONS)[PluginHook]["kind"];

/**
 * Fan-out budget for synchronous hooks. Shared by the dispatcher and by all
 * control-plane paths that can add an active installation (install, upgrade,
 * enable, release reinstate).
 */
export const MAX_SYNC_PLUGINS_PER_HOOK = 3;

/**
 * Capability a plugin must hold to subscribe to a hook. Hooks without an
 * entry (lifecycle hooks) need no data capability.
 */
export const PLUGIN_HOOK_CAPABILITY: Partial<
  Record<PluginHook, PluginCapability>
> = {
  "product:beforeRender": "catalog:read",
  "cart:beforeAddLine": "cart:write",
  "cart:beforeUpdateLine": "cart:write",
  "cart:calculate": "discounts:propose",
  "discount:validate": "discounts:propose",
  "shipping:rates": "shipping:rates:propose",
  "checkout:validate": "checkout:validate",
  "checkout:beforeComplete": "checkout:validate",
  "order:beforeCreate": "orders:write",
  "order:created": "orders:read",
  "order:paid": "orders:read",
  "order:fulfilled": "orders:read",
  "order:cancelled": "orders:read",
  "refund:created": "payments:read",
  "storefront:slot": "storefront:ui",
  "storefront:action": "storefront:ui",
  "admin:interaction": "admin:ui",
  "admin:order-panel": "admin:ui",
};

export interface PluginPublisher {
  id: string;
  name: string;
  url?: string;
  security?: string;
}

export interface PluginStorageDefinition {
  indexes?: string[][];
  uniqueIndexes?: string[][];
}

export interface PluginAdminPage {
  path: string;
  label: string;
  icon?: string;
}

/**
 * Raw admin manifest section. `@edgecart/plugin-blocks` validates the pages,
 * settings schema and declarative blocks; keeping this shape structural lets
 * the SDK stay independent of the renderer package.
 */
export interface PluginAdminManifest {
  pages?: PluginAdminPage[];
  settings?: unknown[];
  blocks?: unknown[];
  orderPanel?: unknown[];
}

export interface PluginManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  version: string;
  description?: string;
  license?: string;
  publisher?: PluginPublisher;
  engines?: { edgecart?: string };
  runtime: PluginRuntime;
  capabilities: PluginCapability[];
  allowedHosts?: string[];
  storage?: Record<string, PluginStorageDefinition>;
  hooks: PluginHook[];
  admin?: PluginAdminManifest;
  storefront?: Record<string, unknown>;
  routes?: Record<string, { permission?: string; public?: boolean }>;
  limits?: { cpuMs?: number; subRequests?: number; wallMs?: number };
  assets?: { entry?: string; basePath?: string };
}

export class PluginManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginManifestError";
  }
}

const TOP_LEVEL_KEYS = new Set([
  "schemaVersion",
  "id",
  "name",
  "version",
  "description",
  "license",
  "publisher",
  "engines",
  "runtime",
  "capabilities",
  "allowedHosts",
  "storage",
  "hooks",
  "admin",
  "storefront",
  "routes",
  "limits",
  "assets",
]);

const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9-]*)+$/;
const SEMVER_PATTERN =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const HOST_PATTERN = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i;
const COLLECTION_PATTERN = /^[a-z][a-z0-9_]*$/;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_CAPABILITIES = 50;
const MAX_HOOKS = 50;
const MAX_ALLOWED_HOSTS = 50;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(field: string, message: string): never {
  throw new PluginManifestError(`${field}: ${message}`);
}

function requiredString(
  object: Record<string, unknown>,
  field: string,
  maxLength = 200
): string {
  const value = object[field];
  if (typeof value !== "string" || value.length === 0) {
    fail(field, "must be a non-empty string");
  }
  if (value.length > maxLength) {
    fail(field, `must be at most ${maxLength} characters`);
  }
  return value;
}

function optionalString(
  object: Record<string, unknown>,
  field: string,
  maxLength = 500
): string | undefined {
  const value = object[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string") fail(field, "must be a string");
  if (value.length > maxLength) {
    fail(field, `must be at most ${maxLength} characters`);
  }
  return value;
}

function stringArray(
  object: Record<string, unknown>,
  field: string
): string[] {
  const value = object[field];
  if (!Array.isArray(value)) fail(field, "must be an array");
  if (value.some((entry) => typeof entry !== "string")) {
    fail(field, "must contain only strings");
  }
  return [...new Set(value as string[])];
}

function validateStorage(value: unknown): Record<string, PluginStorageDefinition> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) fail("storage", "must be an object");
  const result: Record<string, PluginStorageDefinition> = {};
  for (const [collection, definition] of Object.entries(value)) {
    if (!COLLECTION_PATTERN.test(collection)) {
      fail(`storage.${collection}`, "collection name is invalid");
    }
    if (!isRecord(definition)) {
      fail(`storage.${collection}`, "must be an object");
    }
    for (const key of Object.keys(definition)) {
      if (key !== "indexes" && key !== "uniqueIndexes") {
        fail(`storage.${collection}.${key}`, "unknown storage option");
      }
    }
    for (const key of ["indexes", "uniqueIndexes"] as const) {
      const indexes = definition[key];
      if (indexes === undefined) continue;
      if (!Array.isArray(indexes)) {
        fail(`storage.${collection}.${key}`, "must be an array");
      }
      for (const index of indexes) {
        if (!Array.isArray(index) || index.some((field) => typeof field !== "string")) {
          fail(`storage.${collection}.${key}`, "must be arrays of field names");
        }
      }
    }
    result[collection] = definition as PluginStorageDefinition;
  }
  return result;
}

function validateLimits(value: unknown): PluginManifest["limits"] {
  if (value === undefined) return undefined;
  if (!isRecord(value)) fail("limits", "must be an object");
  const limits: NonNullable<PluginManifest["limits"]> = {};
  const bounds = {
    cpuMs: [1, 100],
    subRequests: [0, 50],
    wallMs: [1, 5_000],
  } as const;
  for (const key of ["cpuMs", "subRequests", "wallMs"] as const) {
    const raw = value[key];
    if (raw === undefined) continue;
    if (typeof raw !== "number" || !Number.isInteger(raw)) {
      fail(`limits.${key}`, "must be an integer");
    }
    const [min, max] = bounds[key];
    if (raw < min || raw > max) {
      fail(`limits.${key}`, `must be between ${min} and ${max}`);
    }
    limits[key] = raw;
  }
  return limits;
}

export function parsePluginManifest(input: unknown): PluginManifest {
  if (!isRecord(input)) fail("manifest", "must be an object");
  if (
    new TextEncoder().encode(JSON.stringify(input)).length >
    MAX_MANIFEST_BYTES
  ) {
    fail("manifest", `must be at most ${MAX_MANIFEST_BYTES} bytes`);
  }
  for (const key of Object.keys(input)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      fail(key, "unknown manifest field");
    }
  }
  if (input.schemaVersion !== PLUGIN_MANIFEST_SCHEMA_VERSION) {
    fail("schemaVersion", `must be ${PLUGIN_MANIFEST_SCHEMA_VERSION}`);
  }
  const id = requiredString(input, "id", 128);
  if (!PLUGIN_ID_PATTERN.test(id)) {
    fail("id", "must look like publisher.slug");
  }
  const name = requiredString(input, "name", 100);
  const version = requiredString(input, "version", 64);
  if (!SEMVER_PATTERN.test(version)) fail("version", "must be SemVer");
  const runtime = input.runtime;
  if (runtime !== "sandboxed" && runtime !== "native") {
    fail("runtime", `must be one of ${PLUGIN_RUNTIMES.join(", ")}`);
  }

  const capabilities = stringArray(input, "capabilities");
  if (capabilities.length > MAX_CAPABILITIES) {
    fail("capabilities", `must have at most ${MAX_CAPABILITIES} entries`);
  }
  for (const capability of capabilities) {
    if (!(PLUGIN_CAPABILITIES as readonly string[]).includes(capability)) {
      fail("capabilities", `unknown capability ${capability}`);
    }
  }

  const hooks = stringArray(input, "hooks");
  if (hooks.length > MAX_HOOKS) {
    fail("hooks", `must have at most ${MAX_HOOKS} entries`);
  }
  for (const hook of hooks) {
    if (!(hook in PLUGIN_HOOK_DEFINITIONS)) {
      fail("hooks", `unknown hook ${hook}`);
    }
  }

  const allowedHosts = input.allowedHosts === undefined
    ? undefined
    : stringArray(input, "allowedHosts");
  if (allowedHosts) {
    if (allowedHosts.length > MAX_ALLOWED_HOSTS) {
      fail("allowedHosts", `must have at most ${MAX_ALLOWED_HOSTS} entries`);
    }
    for (const host of allowedHosts) {
      if (!HOST_PATTERN.test(host)) {
        fail("allowedHosts", `invalid host ${host}`);
      }
    }
  }
  if (
    capabilities.includes("network:request") &&
    !capabilities.includes("network:request:unrestricted") &&
    (!allowedHosts || allowedHosts.length === 0)
  ) {
    fail("allowedHosts", "network:request requires at least one host");
  }

  const publisher = input.publisher;
  if (publisher !== undefined) {
    if (!isRecord(publisher)) fail("publisher", "must be an object");
    requiredString(publisher, "id", 64);
    requiredString(publisher, "name", 100);
    optionalString(publisher, "url");
    optionalString(publisher, "security");
  }

  const engines = input.engines;
  if (engines !== undefined && !isRecord(engines)) {
    fail("engines", "must be an object");
  }
  if (isRecord(engines)) {
    for (const key of Object.keys(engines)) {
      if (key !== "edgecart") {
        fail(`engines.${key}`, "unknown engine");
      }
    }
    if (engines.edgecart !== undefined) {
      if (
        typeof engines.edgecart !== "string" ||
        !isValidSemverRange(engines.edgecart)
      ) {
        fail("engines.edgecart", "must be a valid SemVer range");
      }
    }
  }

  const routes = input.routes;
  if (routes !== undefined && !isRecord(routes)) {
    fail("routes", "must be an object");
  }

  return {
    schemaVersion: PLUGIN_MANIFEST_SCHEMA_VERSION,
    id,
    name,
    version,
    ...(optionalString(input, "description", 280) !== undefined
      ? { description: optionalString(input, "description", 280)! }
      : {}),
    ...(optionalString(input, "license", 128) !== undefined
      ? { license: optionalString(input, "license", 128)! }
      : {}),
    ...(publisher !== undefined ? { publisher: publisher as unknown as PluginPublisher } : {}),
    ...(engines !== undefined
      ? { engines: engines as PluginManifest["engines"] }
      : {}),
    runtime,
    capabilities: capabilities as PluginCapability[],
    ...(allowedHosts !== undefined ? { allowedHosts } : {}),
    ...(validateStorage(input.storage) !== undefined
      ? { storage: validateStorage(input.storage)! }
      : {}),
    hooks: hooks as PluginHook[],
    ...(input.admin !== undefined
      ? { admin: input.admin as PluginAdminManifest }
      : {}),
    ...(input.storefront !== undefined
      ? { storefront: input.storefront as Record<string, unknown> }
      : {}),
    ...(routes !== undefined
      ? { routes: routes as PluginManifest["routes"] }
      : {}),
    ...(validateLimits(input.limits) !== undefined
      ? { limits: validateLimits(input.limits)! }
      : {}),
    ...(input.assets !== undefined
      ? { assets: input.assets as PluginManifest["assets"] }
      : {}),
  };
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(object[key])}`)
    .join(",")}}`;
}

export function pluginTrustContract(
  manifest: PluginManifest
): Record<string, unknown> {
  const storage = Object.fromEntries(
    Object.entries(manifest.storage ?? {})
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([collection, definition]) => [
        collection,
        {
          indexes: (definition.indexes ?? []).map((index) => [...index].sort()),
          uniqueIndexes: (definition.uniqueIndexes ?? []).map((index) =>
            [...index].sort()
          ),
        },
      ])
  );
  return {
    capabilities: [...manifest.capabilities].sort(),
    allowedHosts: [...(manifest.allowedHosts ?? [])].sort(),
    storage,
    hooks: [...manifest.hooks].sort(),
    routes: manifest.routes ?? {},
    admin: manifest.admin ?? null,
    storefront: manifest.storefront ?? null,
    // Resource limits change the effective execution contract; bind them to
    // the hash so raising them requires a fresh consent. Omitting the key when
    // no limits are declared keeps hashes (and older publisher signatures)
    // compatible with releases created before limits existed.
    ...(manifest.limits ? { limits: manifest.limits } : {}),
  };
}

export async function computePluginTrustHash(
  manifest: PluginManifest
): Promise<string> {
  const canonical = stableStringify(pluginTrustContract(manifest));
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * SHA-256 over the full parsed manifest. The trust hash deliberately covers
 * only the install contract; this hash pins the remaining metadata (name,
 * description, version, publisher) so a marketplace attestation cannot pair
 * one manifest's trust contract with another manifest's display data.
 */
export async function computePluginManifestHash(
  manifest: PluginManifest
): Promise<string> {
  const canonical = stableStringify(manifest);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
