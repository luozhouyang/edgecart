import { WorkerEntrypoint } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  CommerceError,
  pluginInstallation,
  pluginRelease,
  type CommerceDatabase,
  type PluginInstallationRow,
  type PluginReleaseRow,
} from "@edgecart/commerce-core";
import { getProductById } from "@edgecart/commerce-catalog";
import { getCartForStore } from "@edgecart/commerce-cart";
import {
  parsePluginManifest,
  type PluginCapability,
  type PluginManifest,
} from "@edgecart/plugin-sdk";
import {
  PluginTokenError,
  verifyInvocationToken,
  type InvocationClaims,
} from "./token";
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

function isPrivateHostname(hostname: string): boolean {
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname === "169.254.169.254"
  ) {
    return true;
  }
  if (/^10\./.test(hostname) || /^127\./.test(hostname)) return true;
  if (/^192\.168\./.test(hostname)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(hostname)) return true;
  if (hostname === "[::1]" || hostname === "::1") return true;
  return false;
}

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
      manifest: parsePluginManifest(row.release.manifest),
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
    return await getCartForStore(this.#db(), claims.storeId, cartId);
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
    if (url.username || url.password || isPrivateHostname(url.hostname)) {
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
      signal: AbortSignal.timeout(10_000),
    });
    const declaredLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
      throw new Error("RESPONSE_TOO_LARGE");
    }
    const body = await response.text();
    if (body.length > MAX_RESPONSE_BYTES) {
      throw new Error("RESPONSE_TOO_LARGE");
    }
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body,
    };
  }
}
