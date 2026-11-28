import { WorkerEntrypoint } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  CommerceError,
  appliedRowCount,
  pluginInstallation,
  pluginRelease,
  type CommerceDatabase,
  type PluginInstallationRow,
  type PluginReleaseRow,
} from "@edgecart/commerce-core";
import { getProductById } from "@edgecart/commerce-catalog";
import { getCartForStore } from "@edgecart/commerce-cart";
import {
  type PluginCapability,
  type PluginManifest,
} from "@edgecart/plugin-sdk";
import { getReleaseManifest } from "./manifest-cache";
import { recordPluginAudit } from "./installations";
import {
  assertPluginSettingsSchema,
  changedSettingKeys,
  normalizePluginSettingsUpdate,
  pluginSettingsView,
  settingsSchemaForManifest,
} from "./settings";
import {
  PluginTokenError,
  verifyInvocationToken,
  type InvocationClaims,
} from "./token";
import { isDeniedHostname } from "./url-policy";
import {
  deletePluginKv,
  getPluginKv,
  putPluginKv,
} from "./storage";

export interface PluginBridgeEnv {
  DB: D1Database;
  TOKEN_SECRET: string;
}

export interface PluginHostProps {
  pluginId: string;
}

interface AuthorizedContext {
  claims: InvocationClaims;
  installation: PluginInstallationRow;
  release: PluginReleaseRow;
  manifest: PluginManifest;
}

const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_REQUEST_BODY_BYTES = 64 * 1024;
const MAX_RESPONSE_HEADERS = 50;
const MAX_RESPONSE_HEADER_BYTES = 8 * 1024;

function hostAllowed(hostname: string, allowedHosts: string[]): boolean {
  return allowedHosts.some((allowed) => {
    const normalized = allowed.toLowerCase();
    if (normalized.startsWith("*.")) {
      const suffix = normalized.slice(1);
      return hostname.toLowerCase().endsWith(suffix);
    }
    return hostname.toLowerCase() === normalized;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `cart:read` exposes the cart, not the customer. A plugin without
 * `customers:read`/`customers:pii` receives a cart with the customer identity,
 * contact details, addresses and custom metadata removed.
 */
function cartForCapabilities(
  cart: unknown,
  capabilities: string[]
): unknown {
  if (!isRecord(cart)) return cart;
  const filtered: Record<string, unknown> = { ...cart };
  if (!capabilities.includes("customers:read")) {
    filtered.customer_id = null;
  }
  if (!capabilities.includes("customers:pii")) {
    filtered.email = null;
    filtered.shipping_address = null;
    filtered.billing_address = null;
    filtered.shipping_address_id = null;
    filtered.billing_address_id = null;
    filtered.metadata = {};
  }
  if (
    !capabilities.includes("catalog:read") &&
    Array.isArray(filtered.items)
  ) {
    filtered.items = filtered.items.map((item) => {
      if (!isRecord(item)) return item;
      const copy = { ...item };
      delete copy.metadata;
      return copy;
    });
  }
  return filtered;
}

async function readCappedText(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
    throw new Error("RESPONSE_TOO_LARGE");
  }
  if (!response.body) {
    return await response.text();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("RESPONSE_TOO_LARGE");
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

function copyResponseHeaders(response: Response): Record<string, string> {
  const headers: Record<string, string> = {};
  let count = 0;
  let bytes = 0;
  for (const [name, value] of response.headers.entries()) {
    count += 1;
    bytes += name.length + value.length + 4;
    if (
      count > MAX_RESPONSE_HEADERS ||
      bytes > MAX_RESPONSE_HEADER_BYTES
    ) {
      throw new Error("RESPONSE_TOO_LARGE");
    }
    headers[name] = value;
  }
  return headers;
}

/**
 * Capability bridge exposed to a Dynamic Worker as `env.HOST`.
 *
 * Every method verifies the short-lived invocation token, the install/store
 * binding, the plugin id and the requested capability before touching D1 or
 * the network.
 */
export class PluginHost extends WorkerEntrypoint<
  PluginBridgeEnv,
  PluginHostProps
> {
  #db(): CommerceDatabase {
    return drizzle(this.env.DB) as unknown as CommerceDatabase;
  }

  async #authorize(
    token: string,
    capability: PluginCapability
  ): Promise<AuthorizedContext> {
    let claims: InvocationClaims;
    try {
      claims = await verifyInvocationToken(this.env.TOKEN_SECRET, token);
    } catch (error) {
      if (error instanceof PluginTokenError) {
        throw new Error(error.code);
      }
      throw new Error("TOKEN_INVALID");
    }

    if (claims.pluginId !== this.ctx.props.pluginId) {
      throw new Error("PLUGIN_MISMATCH");
    }
    if (!claims.capabilities.includes(capability)) {
      throw new Error("CAPABILITY_DENIED");
    }

    const db = this.#db();
    const [row] = await db
      .select({
        installation: pluginInstallation,
        release: pluginRelease,
      })
      .from(pluginInstallation)
      .innerJoin(
        pluginRelease,
        eq(pluginInstallation.releaseId, pluginRelease.id)
      )
      .where(
        and(
          eq(pluginInstallation.id, claims.installId),
          eq(pluginInstallation.storeId, claims.storeId)
        )
      )
      .limit(1);

    if (!row || row.installation.status !== "active") {
      throw new Error("INSTALL_INACTIVE");
    }
    if (row.release.yankedAt || row.release.reviewStatus !== "approved") {
      // The kill switch also invalidates tokens that were signed before the
      // release was yanked, so an in-flight invocation cannot keep mutating
      // storage or calling the network.
      throw new Error("RELEASE_INACTIVE");
    }
    if (
      row.installation.pluginId !== claims.pluginId ||
      row.installation.version !== row.release.version
    ) {
      throw new Error("PLUGIN_MISMATCH");
    }
    if (!row.installation.grantedCapabilities.includes(capability)) {
      throw new Error("CAPABILITY_DENIED");
    }

    return {
      claims,
      installation: row.installation,
      release: row.release,
      manifest: getReleaseManifest(row.release),
    };
  }

  async catalogGetProduct(token: string, id: string): Promise<unknown> {
    const { claims } = await this.#authorize(token, "catalog:read");
    if (typeof id !== "string" || id.length === 0 || id.length > 128) {
      throw new CommerceError("invalid_data", "Invalid product id");
    }
    return await getProductById(this.#db(), claims.storeId, id);
  }

  async cartGet(token: string): Promise<unknown> {
    const { claims } = await this.#authorize(token, "cart:read");
    const cartId = claims.subject?.cartId;
    if (!cartId) {
      throw new Error("NO_CART_CONTEXT");
    }
    return cartForCapabilities(
      await getCartForStore(this.#db(), claims.storeId, cartId),
      claims.capabilities
    );
  }

  #assertCollection(
    collection: string,
    context: AuthorizedContext
  ): void {
    if (collection === "kv") return;
    if (!context.manifest.storage?.[collection]) {
      throw new Error("STORAGE_COLLECTION_DENIED");
    }
  }

  async storageGet(
    token: string,
    collection: string,
    key: string
  ): Promise<unknown> {
    const context = await this.#authorize(token, "storage");
    this.#assertCollection(collection, context);
    if (collection !== "kv") {
      throw new Error("STORAGE_COLLECTION_UNSUPPORTED");
    }
    return await getPluginKv(
      this.#db(),
      context.claims.installId,
      context.claims.storeId,
      key
    );
  }

  async storagePut(
    token: string,
    collection: string,
    key: string,
    value: unknown
  ): Promise<void> {
    const context = await this.#authorize(token, "storage");
    this.#assertCollection(collection, context);
    if (collection !== "kv") {
      throw new Error("STORAGE_COLLECTION_UNSUPPORTED");
    }
    await putPluginKv(
      this.#db(),
      context.claims.installId,
      context.claims.storeId,
      key,
      value
    );
  }

  async storageDelete(
    token: string,
    collection: string,
    key: string
  ): Promise<void> {
    const context = await this.#authorize(token, "storage");
    this.#assertCollection(collection, context);
    if (collection !== "kv") {
      throw new Error("STORAGE_COLLECTION_UNSUPPORTED");
    }
    await deletePluginKv(
      this.#db(),
      context.claims.installId,
      context.claims.storeId,
      key
    );
  }

  /**
   * Reads the installation's own settings. Secret fields are returned as the
   * redaction sentinel plus a `secret_configured` flag; the plugin never
   * receives a stored secret it did not write in this request.
   */
  async settingsGet(token: string): Promise<{
    settings: Record<string, unknown>;
    secret_configured: Record<string, boolean>;
  }> {
    const context = await this.#authorize(token, "settings");
    const schema = settingsSchemaForManifest(context.manifest);
    assertPluginSettingsSchema(schema);
    return pluginSettingsView(schema, context.installation.settings);
  }

  /**
   * Writes settings with the same schema and write-only secret rules as the
   * admin API. Omitting a secret (or echoing the sentinel) preserves the
   * stored value; an explicit new value rotates it.
   */
  async settingsSet(
    token: string,
    settings: unknown
  ): Promise<{
    settings: Record<string, unknown>;
    secret_configured: Record<string, boolean>;
  }> {
    const context = await this.#authorize(token, "settings");
    const schema = settingsSchemaForManifest(context.manifest);
    assertPluginSettingsSchema(schema);
    const normalized = normalizePluginSettingsUpdate(
      schema,
      settings,
      context.installation.settings
    );
    const result = await this.#db()
      .update(pluginInstallation)
      .set({ settings: normalized, updatedAt: new Date() })
      .where(
        and(
          eq(pluginInstallation.id, context.claims.installId),
          eq(pluginInstallation.storeId, context.claims.storeId),
          eq(pluginInstallation.status, "active"),
          // Optimistic concurrency: an admin rotation that lands after
          // `#authorize` must not be overwritten by a stale read-modify-write.
          eq(pluginInstallation.updatedAt, context.installation.updatedAt)
        )
      )
      .run();
    if (appliedRowCount(result) !== 1) {
      throw new Error("SETTINGS_CHANGED");
    }
    await recordPluginAudit(this.#db(), {
      storeId: context.claims.storeId,
      installId: context.claims.installId,
      action: "plugin.settings.plugin_update",
      detail: {
        keys: changedSettingKeys(context.installation.settings, normalized),
      },
    });
    return pluginSettingsView(schema, normalized);
  }

  async httpFetch(
    token: string,
    input: {
      url: string;
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    }
  ): Promise<{
    status: number;
    headers: Record<string, string>;
    body: string;
  }> {
    const context = await this.#authorize(token, "network:request");
    let url: URL;
    try {
      url = new URL(input.url);
    } catch {
      throw new Error("INVALID_URL");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new Error("INVALID_URL");
    }
    if (url.username || url.password || isDeniedHostname(url.hostname)) {
      throw new Error("HOST_DENIED");
    }
    if (
      typeof input.body === "string" &&
      new TextEncoder().encode(input.body).length > MAX_REQUEST_BODY_BYTES
    ) {
      throw new Error("REQUEST_TOO_LARGE");
    }
    if (
      !context.claims.capabilities.includes(
        "network:request:unrestricted"
      ) &&
      !hostAllowed(url.hostname, context.manifest.allowedHosts ?? [])
    ) {
      throw new Error("HOST_DENIED");
    }

    const response = await fetch(url, {
      method: input.method ?? "GET",
      headers: input.headers,
      body: input.body,
      redirect: "manual",
      // A request started just before the invocation deadline must not outlive
      // it by the full 10s transport timeout.
      signal: AbortSignal.timeout(
        Math.max(1, Math.min(10_000, context.claims.exp - Date.now()))
      ),
    });
    const headers = copyResponseHeaders(response);
    const body = await readCappedText(response);
    return {
      status: response.status,
      headers,
      body,
    };
  }
}
