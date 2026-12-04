import type {
  PluginCapability,
  PluginHook,
  PluginManifest,
  PluginRuntime,
} from "./manifest";
import type { PluginHookPayload, PluginHookResultValue, PluginLogValue, PluginStorageValue } from "./data";
import type { PluginSettings } from "@edgecart/contract";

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
  debug(...args: PluginLogValue[]): void;
  info(...args: PluginLogValue[]): void;
  warn(...args: PluginLogValue[]): void;
  error(...args: PluginLogValue[]): void;
}

/**
 * Product data exposed to a sandboxed plugin. The kernel projects a
 * `ProductDTO` onto this view; plugins must not depend on columns their
 * capabilities do not cover.
 */
export interface PluginHostProductVariantView {
  id: string;
  product_id: string;
  title: string;
  sku: string | null;
  metadata: PluginSettings;
}

export interface PluginHostProductView {
  id: string;
  title: string;
  subtitle: string | null;
  description: string | null;
  handle: string;
  status: string;
  thumbnail: string | null;
  metadata: PluginSettings;
  variants: PluginHostProductVariantView[];
}

/** Address fields are omitted from the cart view unless PII is granted. */
export interface PluginHostAddressView {
  id?: string;
  customer_id?: string | null;
  company?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  address_1?: string | null;
  address_2?: string | null;
  city?: string | null;
  country_code?: string | null;
  province?: string | null;
  postal_code?: string | null;
  phone?: string | null;
  metadata?: PluginSettings;
}

export interface PluginHostCartLineView {
  id: string;
  product_id: string | null;
  variant_id: string | null;
  quantity: number;
  unit_price: number;
  subtotal: number;
  total: number;
  is_discountable: boolean;
  /** Removed unless the installation holds `catalog:read`. */
  metadata?: PluginSettings;
}

export interface PluginHostShippingMethodView {
  id: string;
  shipping_option_id: string | null;
  amount: number;
}

/** Cart data exposed to a sandboxed plugin. */
export interface PluginHostCartView {
  id: string;
  region_id: string | null;
  customer_id: string | null;
  sales_channel_id: string | null;
  email: string | null;
  currency_code: string;
  locale: string | null;
  completed_at: string | null;
  shipping_address_id: string | null;
  billing_address_id: string | null;
  shipping_address: PluginHostAddressView | null;
  billing_address: PluginHostAddressView | null;
  items: PluginHostCartLineView[];
  shipping_methods: PluginHostShippingMethodView[];
  subtotal: number;
  discount_total: number;
  tax_total: number;
  total: number;
  metadata: PluginSettings;
}

export interface PluginSettingsView {
  settings: PluginSettings;
  secret_configured: Record<string, boolean>;
}

/**
 * The narrow RPC surface a sandboxed plugin receives. Every method takes the
 * short-lived invocation token; the kernel verifies it before touching data.
 */
export interface PluginHostBinding {
  catalogGetProduct(
    token: string,
    id: string
  ): Promise<PluginHostProductView>;
  cartGet(token: string): Promise<PluginHostCartView>;
  settingsGet(token: string): Promise<PluginSettingsView>;
  settingsSet(
    token: string,
    settings: PluginSettings
  ): Promise<PluginSettingsView>;
  storageGet(
    token: string,
    collection: string,
    key: string
  ): Promise<PluginStorageValue | null>;
  storagePut(
    token: string,
    collection: string,
    key: string,
    value: PluginStorageValue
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

export interface HookInvocation<Payload = PluginHookPayload> {
  v: 1;
  invocationId: string;
  hook: PluginHook;
  storeId: string;
  installId: string;
  pluginId: string;
  pluginVersion: string;
  payload: Payload;
  /** The installation's merchant-configured settings. */
  config: PluginSettings;
  context: InvocationContext;
  token: string;
}

export interface PluginContext {
  storeId: string;
  installId: string;
  pluginId: string;
  config: PluginSettings;
  storage: {
    get(key: string): Promise<PluginStorageValue | null>;
    put(key: string, value: PluginStorageValue): Promise<void>;
    delete(key: string): Promise<void>;
  };
  catalog: {
    getProduct(id: string): Promise<PluginHostProductView>;
  };
  cart: {
    get(): Promise<PluginHostCartView>;
  };
  settings: {
    get(): Promise<PluginSettingsView>;
    set(settings: PluginSettings): Promise<PluginSettingsView>;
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

export type HookHandler<Payload = PluginHookPayload> = (
  invocation: HookInvocation<Payload>,
  context: PluginContext
) => PluginHookResultValue | Promise<PluginHookResultValue>;

export interface PluginDefinition {
  manifest: PluginManifest;
  hooks?: Partial<Record<PluginHook, HookHandler>>;
}

export function definePlugin(definition: PluginDefinition): PluginDefinition {
  return definition;
}

export type Adjustment = {
  kind:
    | "line_discount"
    | "order_discount"
    | "shipping_discount";
  targetId?: string;
  code?: string;
  amount: { currency: string; minorUnits: number };
  message?: string;
  metadata?: Record<string, string>;
};

export type PolicyDecision = {
  allow: boolean;
  reason?: string;
};

export type HookSuccess = {
  ok: true;
  value?: PluginHookResultValue;
};

export type HookFailure = {
  ok: false;
  error: {
    code: PluginErrorCode | string;
    message?: string;
  };
};

export type HookResponse = HookSuccess | HookFailure;

function jsonResponse(body: PluginHookResultValue): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}

function createPluginContext(
  invocation: HookInvocation,
  env: PluginEnv
): PluginContext {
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
    config: invocation.config,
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
export function createPluginFetchHandler(
  plugin: PluginDefinition
): (request: Request, env: PluginEnv) => Promise<Response> {
  return async (request, env) => {
    let invocation: HookInvocation;
    try {
      invocation = await request.json<HookInvocation>();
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
