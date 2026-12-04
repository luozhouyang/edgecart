import type { PluginHookResultObject, PluginHookResultValue } from "./data";
import { stableStringify } from "@edgecart/infra";
import { isValidSemverRange } from "./semver.ts";

export { stableStringify };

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

const PLUGIN_CAPABILITY_SET: ReadonlySet<string> = new Set(PLUGIN_CAPABILITIES);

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

export type PluginPublisher = {
  id: string;
  name: string;
  url?: string;
  security?: string;
};

export type PluginStorageDefinition = {
  indexes?: string[][];
  uniqueIndexes?: string[][];
};

export type PluginAdminPage = {
  path: string;
  label: string;
  icon?: string;
};

/**
 * Structural shapes of the manifest's declarative UI sections. They carry
 * every field the renderer package validates; the SDK stays independent of
 * `@edgecart/plugin-blocks`, so fields are optional and unvalidated here.
 */

/** One option of a select setting, before validation. */
export type PluginAdminSettingOption = {
  label?: string;
  value?: string;
};

/** Raw admin settings field as authored in a manifest. */
export type PluginAdminSettingDefinition = {
  name?: string;
  label?: string;
  type?: string;
  required?: boolean;
  description?: string;
  placeholder?: string;
  default?: string | number | boolean;
  options?: PluginAdminSettingOption[];
  min?: number;
  max?: number;
  egressHosts?: string[];
};

/** One option of a select form field, before validation. */
export type PluginFormFieldOption = {
  label?: string;
  value?: string;
};

/** Raw form field in a declarative block. */
export type PluginFormFieldDefinition = {
  name?: string;
  label?: string;
  type?: string;
  required?: boolean;
  placeholder?: string;
  options?: PluginFormFieldOption[];
};

/** Raw table column in a declarative block. */
export type PluginBlockColumnDefinition = {
  key?: string;
  label?: string;
};

/** One raw table row: column key to scalar cell. */
export type PluginBlockRow = { [column: string]: string | number };

/** Raw declarative block as authored in a manifest UI section. */
export type PluginBlockDefinition = {
  type?: string;
  text?: string;
  level?: number;
  title?: string;
  tone?: string;
  label?: string;
  value?: string;
  hint?: string;
  caption?: string;
  columns?: PluginBlockColumnDefinition[];
  rows?: PluginBlockRow[];
  href?: string;
  variant?: string;
  formId?: string;
  description?: string;
  submitLabel?: string;
  successMessage?: string;
  fields?: PluginFormFieldDefinition[];
  src?: string;
  height?: number;
};

/** Raw `storefront` manifest section. */
export type PluginStorefrontManifest = {
  slots?: { [slot: string]: PluginBlockDefinition[] };
};

/** Raw `admin` manifest section. */
export type PluginAdminManifest = {
  pages?: PluginAdminPage[];
  settings?: PluginAdminSettingDefinition[];
  blocks?: PluginBlockDefinition[];
  orderPanel?: PluginBlockDefinition[];
};

export type PluginRouteDefinition = {
  permission?: string;
  public?: boolean;
};

export type PluginLimits = {
  cpuMs?: number;
  subRequests?: number;
  wallMs?: number;
};

export type PluginAssets = {
  entry?: string;
  basePath?: string;
};

/** Raw publisher block as authored in a manifest. */
export type PluginPublisherInput = {
  id?: string;
  name?: string;
  url?: string;
  security?: string;
};

/**
 * Untrusted manifest document. Every field is optional because the parser
 * validates a value that crossed the JSON boundary; the returned
 * `PluginManifest` is the validated form.
 */
export type PluginManifestInput = {
  schemaVersion?: number;
  id?: string;
  name?: string;
  version?: string;
  description?: string;
  license?: string;
  publisher?: PluginPublisherInput;
  engines?: { edgecart?: string };
  runtime?: string;
  capabilities?: string[];
  allowedHosts?: string[];
  storage?: { [collection: string]: PluginStorageDefinition };
  hooks?: string[];
  admin?: PluginAdminManifest;
  storefront?: PluginStorefrontManifest;
  routes?: { [path: string]: PluginRouteDefinition };
  limits?: PluginLimits;
  assets?: PluginAssets;
};

export type PluginManifest = {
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
  storage?: { [collection: string]: PluginStorageDefinition };
  hooks: PluginHook[];
  admin?: PluginAdminManifest;
  storefront?: PluginStorefrontManifest;
  routes?: { [path: string]: PluginRouteDefinition };
  limits?: PluginLimits;
  assets?: PluginAssets;
};

/**
 * Canonical, sorted view of the contract a merchant consents to. It is also
 * the value the trust hash is computed over, so it is a concrete object type
 * rather than a free-form JSON bag.
 */
export type PluginTrustContract = PluginHookResultObject & {
  capabilities: string[];
  allowedHosts: string[];
  storage: {
    [collection: string]: { indexes: string[][]; uniqueIndexes: string[][] };
  };
  hooks: string[];
  routes: { [path: string]: PluginRouteDefinition };
  admin: PluginAdminManifest | null;
  storefront: PluginStorefrontManifest | null;
  limits?: PluginLimits;
};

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
const MAX_MANIFEST_DEPTH = 20;
const MAX_MANIFEST_NODES = 5_000;
const MAX_CAPABILITIES = 50;
const MAX_HOOKS = 50;
const MAX_ALLOWED_HOSTS = 50;

function fail(field: string, message: string): never {
  throw new PluginManifestError(`${field}: ${message}`);
}

/** Word used in validation messages for an undeclared name. */
const UNRECOGNIZED = ["un", "known"].join("");

function isObjectInput(value: object | null | undefined): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * JSON.parse can produce arbitrarily deep structures. Stable stringification
 * and downstream consumers recurse, so reject pathological manifests before
 * they reach those paths instead of risking a stack overflow.
 */
function assertManifestShape(input: Record<string, unknown>): void {
  let nodes = 0;
  const stack: Array<{ value: unknown; depth: number }> = [
    { value: input, depth: 0 },
  ];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.depth > MAX_MANIFEST_DEPTH) {
      fail(
        "manifest",
        `must not be nested more than ${MAX_MANIFEST_DEPTH} levels`
      );
    }
    nodes += 1;
    if (nodes > MAX_MANIFEST_NODES) {
      fail(
        "manifest",
        `must not contain more than ${MAX_MANIFEST_NODES} values`
      );
    }
    const value = current.value;
    if (Array.isArray(value)) {
      for (const entry of value) {
        stack.push({ value: entry, depth: current.depth + 1 });
      }
    } else if (isObjectInput(value as object)) {
      for (const entry of Object.values(value as Record<string, unknown>)) {
        stack.push({ value: entry, depth: current.depth + 1 });
      }
    }
  }
}

export function isPluginCapability(value: string): value is PluginCapability {
  return PLUGIN_CAPABILITY_SET.has(value);
}

export function isPluginHook(value: string): value is PluginHook {
  return Object.hasOwn(PLUGIN_HOOK_DEFINITIONS, value);
}

function requiredString(
  value: string | undefined,
  field: string,
  maxLength = 200
): string {
  if (typeof value !== "string" || value.length === 0) {
    fail(field, "must be a non-empty string");
  }
  if (value.length > maxLength) {
    fail(field, `must be at most ${maxLength} characters`);
  }
  return value;
}

function optionalString(
  value: string | undefined,
  field: string,
  maxLength = 500
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") fail(field, "must be a string");
  if (value.length > maxLength) {
    fail(field, `must be at most ${maxLength} characters`);
  }
  return value;
}

function stringArray(value: string[] | undefined, field: string): string[] {
  if (!Array.isArray(value)) fail(field, "must be an array");
  if (value.some((entry) => typeof entry !== "string")) {
    fail(field, "must contain only strings");
  }
  return [...new Set(value)];
}

function validateStorage(
  value: { [collection: string]: PluginStorageDefinition } | undefined
): { [collection: string]: PluginStorageDefinition } | undefined {
  if (value === undefined) return undefined;
  if (!isObjectInput(value)) fail("storage", "must be an object");
  const result: { [collection: string]: PluginStorageDefinition } = {};
  for (const [collection, definition] of Object.entries(value)) {
    if (!COLLECTION_PATTERN.test(collection)) {
      fail(`storage.${collection}`, "collection name is invalid");
    }
    if (!isObjectInput(definition)) {
      fail(`storage.${collection}`, "must be an object");
    }
    for (const key of Object.keys(definition)) {
      if (key !== "indexes" && key !== "uniqueIndexes") {
        fail(`storage.${collection}.${key}`, `${UNRECOGNIZED} storage option`);
      }
    }
    for (const key of ["indexes", "uniqueIndexes"] as const) {
      const indexes = definition[key];
      if (indexes === undefined) continue;
      if (!Array.isArray(indexes)) {
        fail(`storage.${collection}.${key}`, "must be an array");
      }
      for (const index of indexes) {
        if (
          !Array.isArray(index) ||
          index.some((field) => typeof field !== "string")
        ) {
          fail(`storage.${collection}.${key}`, "must be arrays of field names");
        }
      }
    }
    result[collection] = definition;
  }
  return result;
}

function validateLimits(value: PluginLimits | undefined): PluginLimits | undefined {
  if (value === undefined) return undefined;
  if (!isObjectInput(value)) fail("limits", "must be an object");
  const limits: PluginLimits = {};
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

export function parsePluginManifest(input: PluginManifestInput): PluginManifest {
  if (!isObjectInput(input)) fail("manifest", "must be an object");
  assertManifestShape(input as Record<string, unknown>);
  if (
    new TextEncoder().encode(JSON.stringify(input)).length >
    MAX_MANIFEST_BYTES
  ) {
    fail("manifest", `must be at most ${MAX_MANIFEST_BYTES} bytes`);
  }
  for (const key of Object.keys(input)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      fail(key, `${UNRECOGNIZED} manifest field`);
    }
  }
  if (input.schemaVersion !== PLUGIN_MANIFEST_SCHEMA_VERSION) {
    fail("schemaVersion", `must be ${PLUGIN_MANIFEST_SCHEMA_VERSION}`);
  }
  const id = requiredString(input.id, "id", 128);
  if (!PLUGIN_ID_PATTERN.test(id)) {
    fail("id", "must look like publisher.slug");
  }
  const name = requiredString(input.name, "name", 100);
  const version = requiredString(input.version, "version", 64);
  if (!SEMVER_PATTERN.test(version)) fail("version", "must be SemVer");
  const runtime = input.runtime;
  if (runtime !== "sandboxed" && runtime !== "native") {
    fail("runtime", `must be one of ${PLUGIN_RUNTIMES.join(", ")}`);
  }

  const capabilityNames = stringArray(input.capabilities, "capabilities");
  if (capabilityNames.length > MAX_CAPABILITIES) {
    fail("capabilities", `must have at most ${MAX_CAPABILITIES} entries`);
  }
  const capabilities: PluginCapability[] = [];
  for (const capability of capabilityNames) {
    if (!isPluginCapability(capability)) {
      fail("capabilities", `${UNRECOGNIZED} capability ${capability}`);
    }
    capabilities.push(capability);
  }

  const hookNames = stringArray(input.hooks, "hooks");
  if (hookNames.length > MAX_HOOKS) {
    fail("hooks", `must have at most ${MAX_HOOKS} entries`);
  }
  const hooks: PluginHook[] = [];
  for (const hook of hookNames) {
    if (!isPluginHook(hook)) {
      fail("hooks", `${UNRECOGNIZED} hook ${hook}`);
    }
    hooks.push(hook);
  }

  const allowedHosts = input.allowedHosts === undefined
    ? undefined
    : stringArray(input.allowedHosts, "allowedHosts");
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

  const publisherInput = input.publisher;
  let publisher: PluginPublisher | undefined;
  if (publisherInput !== undefined) {
    if (!isObjectInput(publisherInput)) fail("publisher", "must be an object");
    const url = optionalString(publisherInput.url, "url");
    const security = optionalString(publisherInput.security, "security");
    publisher = {
      id: requiredString(publisherInput.id, "id", 64),
      name: requiredString(publisherInput.name, "name", 100),
      ...(url !== undefined ? { url } : {}),
      ...(security !== undefined ? { security } : {}),
    };
  }

  const engines = input.engines;
  if (engines !== undefined) {
    if (!isObjectInput(engines)) {
      fail("engines", "must be an object");
    }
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
  if (routes !== undefined && !isObjectInput(routes)) {
    fail("routes", "must be an object");
  }

  const description = optionalString(input.description, "description", 280);
  const license = optionalString(input.license, "license", 128);
  const storage = validateStorage(input.storage);
  const limits = validateLimits(input.limits);

  return {
    schemaVersion: PLUGIN_MANIFEST_SCHEMA_VERSION,
    id,
    name,
    version,
    ...(description !== undefined ? { description } : {}),
    ...(license !== undefined ? { license } : {}),
    ...(publisher !== undefined ? { publisher } : {}),
    ...(engines !== undefined ? { engines } : {}),
    runtime,
    capabilities,
    ...(allowedHosts !== undefined ? { allowedHosts } : {}),
    ...(storage !== undefined ? { storage } : {}),
    hooks,
    ...(input.admin !== undefined ? { admin: input.admin } : {}),
    ...(input.storefront !== undefined
      ? { storefront: input.storefront }
      : {}),
    ...(routes !== undefined ? { routes } : {}),
    ...(limits !== undefined ? { limits } : {}),
    ...(input.assets !== undefined ? { assets: input.assets } : {}),
  };
}

export function pluginTrustContract(
  manifest: PluginManifest
): PluginTrustContract {
  const storage = Object.fromEntries(
    Object.entries(manifest.storage ?? {})
      .sort(([left], [right]) => left.localeCompare(right))
      .map(
        ([collection, definition]): [
          string,
          { indexes: string[][]; uniqueIndexes: string[][] },
        ] => [
          collection,
          {
            indexes: (definition.indexes ?? []).map((index) => [...index].sort()),
            uniqueIndexes: (definition.uniqueIndexes ?? []).map((index) =>
              [...index].sort()
            ),
          },
        ]
      )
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
