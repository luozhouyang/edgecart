import type {
  PluginCapability,
  PluginHook,
  PluginManifest,
  PluginRuntime,
} from "./manifest";

export const PLUGIN_ERROR_CODES = [
  "HOOK_NOT_IMPLEMENTED",
  "PLUGIN_ERROR",
  "INVALID_RESPONSE",
  "CAPABILITY_DENIED",
  "TOKEN_EXPIRED",
  "TOKEN_INVALID",
  "INSTALL_INACTIVE",
  "PLUGIN_MISMATCH",
  "RATE_LIMITED",
] as const;
export type PluginErrorCode = (typeof PLUGIN_ERROR_CODES)[number];

export interface PluginLogger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/**
 * The narrow RPC surface a sandboxed plugin receives. Every method takes the
 * short-lived invocation token; the kernel verifies it before touching data.
 */
export interface PluginSettingsView {
  settings: Record<string, unknown>;
  secret_configured: Record<string, boolean>;
}

export interface PluginHostBinding {
  catalogGetProduct(token: string, id: string): Promise<unknown>;
  cartGet(token: string): Promise<unknown>;
  settingsGet(token: string): Promise<PluginSettingsView>;
  settingsSet(
    token: string,
    settings: Record<string, unknown>
  ): Promise<PluginSettingsView>;
  storageGet(
    token: string,
    collection: string,
    key: string
  ): Promise<unknown>;
  storagePut(
    token: string,
    collection: string,
    key: string,
    value: unknown
  ): Promise<void>;
  storageDelete(
    token: string,
    collection: string,
    key: string
  ): Promise<void>;
  httpFetch(
    token: string,
    input: {
      url: string;
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      secret_headers?: Record<
        string,
        { setting: string; prefix?: string }
      >;
    }
  ): Promise<{
    status: number;
    headers: Record<string, string>;
    body: string;
  }>;
}

export interface PluginEnv {
  HOST?: PluginHostBinding;
}

export interface InvocationContext {
  requestId: string;
  now: string;
  locale?: string;
  currency?: string;
  actor?: {
    type: "admin" | "customer" | "system";
    id?: string;
  };
}

export interface HookInvocation<Payload = unknown> {
  v: 1;
  invocationId: string;
  hook: PluginHook;
  storeId: string;
  installId: string;
  pluginId: string;
  pluginVersion: string;
  payload: Payload;
  /** The installation's merchant-configured settings. */
  config: Record<string, unknown>;
  context: InvocationContext;
  token: string;
}

export interface PluginContext<Config = Record<string, unknown>> {
  storeId: string;
  installId: string;
  pluginId: string;
  config: Config;
  storage: {
    get(key: string): Promise<unknown>;
    put(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<void>;
  };
  catalog: {
    getProduct(id: string): Promise<unknown>;
  };
  cart: {
    get(): Promise<unknown>;
  };
  settings: {
    get(): Promise<PluginSettingsView>;
    set(settings: Record<string, unknown>): Promise<PluginSettingsView>;
  };
  http: {
    fetch(
      url: string,
      init?: {
        method?: string;
        headers?: Record<string, string>;
        body?: string;
      }
    ): Promise<{
      status: number;
      headers: Record<string, string>;
      body: string;
    }>;
  };
  logger: PluginLogger;
  now(): Date;
}

export type HookHandler<Payload = unknown, Config = Record<string, unknown>> = (
  invocation: HookInvocation<Payload>,
  context: PluginContext<Config>
) => unknown | Promise<unknown>;

export interface PluginDefinition<Config = Record<string, unknown>> {
  manifest: PluginManifest;
  hooks?: Partial<Record<PluginHook, HookHandler<unknown, Config>>>;
}

export function definePlugin<Config = Record<string, unknown>>(
  definition: PluginDefinition<Config>
): PluginDefinition<Config> {
  return definition;
}

export interface Adjustment {
  kind:
    | "line_discount"
    | "order_discount"
    | "shipping_discount";
  targetId?: string;
  code?: string;
  amount: { currency: string; minorUnits: number };
  message?: string;
  metadata?: Record<string, string>;
}

export interface PolicyDecision {
  allow: boolean;
  reason?: string;
}

export interface HookSuccess {
  ok: true;
  value?: unknown;
}

export interface HookFailure {
  ok: false;
  error: {
    code: PluginErrorCode | string;
    message?: string;
  };
}

export type HookResponse = HookSuccess | HookFailure;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

function createPluginContext<Config>(
  invocation: HookInvocation,
  env: PluginEnv
): PluginContext<Config> {
  const token = invocation.token;
  const host = env.HOST;
  if (!host) {
    throw new Error("Plugin host binding is missing");
  }

  const requireHost = (): PluginHostBinding => host;

  return {
    storeId: invocation.storeId,
    installId: invocation.installId,
    pluginId: invocation.pluginId,
    config: invocation.config as Config,
    storage: {
      get: (key) => requireHost().storageGet(token, "kv", key),
      put: (key, value) =>
        requireHost().storagePut(token, "kv", key, value),
      delete: (key) =>
        requireHost().storageDelete(token, "kv", key),
    },
    catalog: {
      getProduct: (id) => requireHost().catalogGetProduct(token, id),
    },
    cart: {
      get: () => requireHost().cartGet(token),
    },
    settings: {
      get: () => requireHost().settingsGet(token),
      set: (settings) => requireHost().settingsSet(token, settings),
    },
    http: {
      fetch: (url, init) =>
        requireHost().httpFetch(token, { url, ...init }),
    },
    logger: {
      debug: (...args) =>
        console.debug(`[plugin:${invocation.pluginId}]`, ...args),
      info: (...args) =>
        console.info(`[plugin:${invocation.pluginId}]`, ...args),
      warn: (...args) =>
        console.warn(`[plugin:${invocation.pluginId}]`, ...args),
      error: (...args) =>
        console.error(`[plugin:${invocation.pluginId}]`, ...args),
    },
    now: () => new Date(invocation.context.now),
  };
}

/**
 * Default fetch handler for a sandboxed plugin bundle. The kernel posts a
 * HookInvocation and receives a JSON HookResponse.
 */
export function createPluginFetchHandler<Config>(
  plugin: PluginDefinition<Config>
): (request: Request, env: PluginEnv) => Promise<Response> {
  return async (request, env) => {
    let invocation: HookInvocation;
    try {
      invocation = (await request.json()) as HookInvocation;
    } catch {
      return jsonResponse({
        ok: false,
        error: { code: "INVALID_RESPONSE", message: "invalid invocation" },
      } satisfies HookFailure);
    }

    const handler = plugin.hooks?.[invocation.hook];
    if (!handler) {
      return jsonResponse({
        ok: false,
        error: {
          code: "HOOK_NOT_IMPLEMENTED",
          message: `No handler for ${invocation.hook}`,
        },
      } satisfies HookFailure);
    }

    try {
      const value = await handler(invocation, createPluginContext(invocation, env));
      return jsonResponse({ ok: true, value } satisfies HookSuccess);
    } catch (error) {
      return jsonResponse({
        ok: false,
        error: {
          code: "PLUGIN_ERROR",
          message: error instanceof Error ? error.message : String(error),
        },
      } satisfies HookFailure);
    }
  };
}
