import { WorkerEntrypoint } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { CommerceError, appliedRowCount, createCommerceDatabase, pluginInstallation, pluginRelease, type CommerceDatabase, type PluginInstallationRow, type PluginReleaseRow } from "@edgecart/commerce-core";
import type { CartAddressDTO, CartDTO, ProductDTO, PluginSettings } from "@edgecart/contract";
import { getProductById } from "@edgecart/commerce-catalog";
import { getCartForStore } from "@edgecart/commerce-cart";
import {
  type PluginCapability,
  type PluginHostCartView,
  type PluginHostProductView,
  type PluginManifest,
  type PluginStorageValue,
} from "@edgecart/plugin-sdk";
import { getReleaseManifest } from "./manifest-cache";
import { recordPluginAudit } from "./installations";
import {
  assertPluginSettingsSchema,
  changedSettingKeys,
  normalizePluginSettingsUpdate,
  pluginSettingsView,
  settingsSchemaForManifest,
  type PluginSettingsView,
} from "./settings";
import {
  PluginTokenError,
  verifyInvocationToken,
  type InvocationClaims,
} from "./token";
import { isDeniedHostname } from "./url-policy";
import {
  decryptSecret,
  reencryptSettingsSecrets,
} from "./secret-cipher";
import {
  deletePluginKv,
  getPluginKv,
  putPluginKv,
} from "./storage";

interface DnsJsonResponse {
  Status?: number;
  Answer?: { type?: number; data?: string }[];
}

export interface PluginBridgeEnv {
  DB: D1Database;
  TOKEN_SECRET: string;
  /** Optional dedicated key; falls back to TOKEN_SECRET with HKDF separation. */
  PLUGIN_ENCRYPTION_KEY?: string;
  /**
   * Comma-separated previous encryption keys. During rotation the current key
   * decrypts old envelopes, and the next settings write re-encrypts them.
   */
  PLUGIN_ENCRYPTION_KEY_PREVIOUS?: string;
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
const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

const DNS_CACHE_TTL_MS = 60_000;
const DNS_CACHE_MAX = 1_024;
const dnsCache = new Map<string, number>();

function cacheDnsAnswer(hostname: string): void {
  const key = hostname.toLowerCase();
  dnsCache.delete(key);
  dnsCache.set(key, Date.now() + DNS_CACHE_TTL_MS);
  while (dnsCache.size > DNS_CACHE_MAX) {
    const oldest = dnsCache.keys().next().value;
    if (oldest === undefined) break;
    dnsCache.delete(oldest);
  }
}

function isIpLiteral(hostname: string): boolean {
  return (
    hostname.startsWith("[") ||
    hostname.includes(":") ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)
  );
}

async function queryDns(
  hostname: string,
  type: "A" | "AAAA"
): Promise<string[]> {
  const response = await fetch(
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(
      hostname
    )}&type=${type}`,
    {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(2_000),
    }
  );
  if (!response.ok) {
    throw new Error("DNS_CHECK_FAILED");
  }
  const body = await response.json<DnsJsonResponse>();
  if (body.Status !== 0) {
    throw new Error("DNS_CHECK_FAILED");
  }
  // Only A (1) / AAAA (28) records are addresses. A CNAME-only answer does
  // not prove where the subsequent fetch will connect.
  return (Array.isArray(body.Answer) ? body.Answer : [])
    .filter((answer) => answer.type === 1 || answer.type === 28)
    .map((answer) => answer.data)
    .filter((data): data is string => typeof data === "string");
}

/**
 * Rejects hostnames whose DNS answers point at loopback/private addresses.
 * Workers' fetch cannot be pinned to a pre-resolved address, so this is a
 * preflight reduction rather than a complete fix for DNS rebinding; the
 * literal policy in `url-policy.ts` remains the primary defense.
 *
 * The two address families are resolved independently: one family failing
 * (for example a resolver SERVFAIL for AAAA) must not reject a host whose
 * other family returned public addresses. A family that succeeds with no
 * address records contributes nothing.
 */
async function assertPublicDns(hostname: string): Promise<void> {
  if (isIpLiteral(hostname)) return;
  const key = hostname.toLowerCase();
  if ((dnsCache.get(key) ?? 0) > Date.now()) return;

  const settled = await Promise.allSettled([
    queryDns(key, "A"),
    queryDns(key, "AAAA"),
  ]);
  const answers = settled
    .filter(
      (entry): entry is PromiseFulfilledResult<string[]> =>
        entry.status === "fulfilled"
    )
    .flatMap((entry) => entry.value);
  if (answers.length === 0) {
    // Every family failed, or every successful answer was empty (NODATA).
    throw new Error("DNS_CHECK_FAILED");
  }
  if (
    answers.some((answer) =>
      isDeniedHostname(
        !answer.startsWith("[") && answer.includes(":")
          ? `[${answer}]`
          : answer
      )
    )
  ) {
    throw new Error("HOST_DENIED");
  }
  cacheDnsAnswer(key);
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
 * `cart:read` exposes the cart, not the customer. A plugin without
 * `customers:read`/`customers:pii` receives a cart with the customer identity,
 * contact details, addresses and custom metadata removed.
 */
/** Projects the public cart DTO onto the plugin SDK's snake_case view. */
function toPluginAddressView(
  address: CartAddressDTO | null
): PluginHostCartView["shipping_address"] {
  if (!address) {
    return null;
  }
  return {
    id: address.id,
    customer_id: address.customerId,
    company: address.company,
    first_name: address.firstName,
    last_name: address.lastName,
    address_1: address.address1,
    address_2: address.address2,
    city: address.city,
    country_code: address.countryCode,
    province: address.province,
    postal_code: address.postalCode,
    phone: address.phone,
    metadata: address.metadata,
  };
}

function toPluginCartView(cart: CartDTO): PluginHostCartView {
  return {
    id: cart.id,
    region_id: cart.regionId,
    customer_id: cart.customerId,
    sales_channel_id: cart.salesChannelId,
    email: cart.email,
    currency_code: cart.currencyCode,
    locale: cart.locale,
    completed_at: cart.completedAt,
    shipping_address_id: cart.shippingAddressId,
    billing_address_id: cart.billingAddressId,
    shipping_address: toPluginAddressView(cart.shippingAddress),
    billing_address: toPluginAddressView(cart.billingAddress),
    items: cart.items.map((item) => ({
      id: item.id,
      product_id: item.productId,
      variant_id: item.variantId,
      quantity: item.quantity,
      unit_price: item.unitPrice,
      subtotal: item.subtotal,
      total: item.total,
      is_discountable: item.isDiscountable,
      metadata: item.metadata,
    })),
    shipping_methods: cart.shippingMethods.map((method) => ({
      id: method.id,
      shipping_option_id: method.shippingOptionId,
      amount: method.amount,
    })),
    subtotal: cart.subtotal,
    discount_total: cart.discountTotal,
    tax_total: cart.taxTotal,
    total: cart.total,
    metadata: cart.metadata,
  };
}

/** Projects the product DTO onto the plugin SDK's snake_case view. */
function toPluginProductView(product: ProductDTO): PluginHostProductView {
  return {
    id: product.id,
    title: product.title,
    subtitle: product.subtitle,
    description: product.description,
    handle: product.handle,
    status: product.status,
    thumbnail: product.thumbnail,
    metadata: product.metadata,
    variants: product.variants.map((variant) => ({
      id: variant.id,
      product_id: variant.productId,
      title: variant.title,
      sku: variant.sku,
      metadata: variant.metadata,
    })),
  };
}

function cartForCapabilities(
  cart: PluginHostCartView,
  capabilities: string[]
): PluginHostCartView {
  if (typeof cart !== "object" || cart === null || Array.isArray(cart)) {
    return cart;
  }
  const filtered: PluginHostCartView = { ...cart };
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
      if (typeof item !== "object" || item === null || Array.isArray(item)) {
        return item;
      }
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
    return createCommerceDatabase(this.env.DB);
  }

  #settingsSecret(): string {
    return this.env.PLUGIN_ENCRYPTION_KEY || this.env.TOKEN_SECRET;
  }

  #previousSettingsSecrets(): string[] {
    return (this.env.PLUGIN_ENCRYPTION_KEY_PREVIOUS ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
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
      row.release.yankedAt ||
      row.release.marketplaceRevokedAt ||
      row.release.reviewStatus !== "approved"
    ) {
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

  async catalogGetProduct(
    token: string,
    id: string
  ): Promise<PluginHostProductView> {
    const { claims } = await this.#authorize(token, "catalog:read");
    if (typeof id !== "string" || id.length === 0 || id.length > 128) {
      throw new CommerceError("invalid_data", "Invalid product id");
    }
    return toPluginProductView(
      await getProductById(this.#db(), claims.storeId, id)
    );
  }

  async cartGet(token: string): Promise<PluginHostCartView> {
    const { claims } = await this.#authorize(token, "cart:read");
    const cartId = claims.subject?.cartId;
    if (!cartId) {
      throw new Error("NO_CART_CONTEXT");
    }
    return cartForCapabilities(
      toPluginCartView(
        await getCartForStore(this.#db(), claims.storeId, cartId)
      ),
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
  ): Promise<PluginStorageValue | null> {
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
    value: PluginStorageValue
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
  async settingsGet(token: string): Promise<PluginSettingsView> {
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
    settings: PluginSettings
  ): Promise<PluginSettingsView> {
    const context = await this.#authorize(token, "settings");
    const schema = settingsSchemaForManifest(context.manifest);
    assertPluginSettingsSchema(schema);
    const normalized = normalizePluginSettingsUpdate(
      schema,
      settings,
      context.installation.settings
    );
    const stored = await reencryptSettingsSecrets(
      schema,
      normalized,
      this.#settingsSecret(),
      this.#previousSettingsSecrets()
    );
    const result = await this.#db()
      .update(pluginInstallation)
      .set({ settings: stored, updatedAt: new Date() })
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
      /**
       * Host-side secret injection. Maps a request header to a declared
       * secret setting; the sandbox never receives the plaintext.
       */
      secret_headers?: Record<
        string,
        { setting: string; prefix?: string }
      >;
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
    await assertPublicDns(url.hostname);

    const requestHeaders: Record<string, string> = {
      ...(input.headers ?? {}),
    };
    const secretHeaders = input.secret_headers;
    if (secretHeaders !== undefined) {
      if (url.protocol !== "https:") {
        throw new Error("INVALID_SECRET_HEADER");
      }
      if (
        typeof secretHeaders !== "object" ||
        secretHeaders === null ||
        Array.isArray(secretHeaders)
      ) {
        throw new Error("INVALID_SECRET_HEADER");
      }
      if (Object.keys(secretHeaders).length > 10) {
        throw new Error("INVALID_SECRET_HEADER");
      }
      if (!context.claims.capabilities.includes("settings")) {
        throw new Error("CAPABILITY_DENIED");
      }
      const schema = settingsSchemaForManifest(context.manifest);
      for (const [headerName, config] of Object.entries(secretHeaders)) {
        if (
          !HEADER_NAME_PATTERN.test(headerName) ||
          headerName.length > 128 ||
          typeof config !== "object" ||
          config === null ||
          Array.isArray(config) ||
          typeof config.setting !== "string" ||
          (config.prefix !== undefined &&
            (typeof config.prefix !== "string" ||
              config.prefix.length > 256 ||
              /[\r\n]/.test(config.prefix)))
        ) {
          throw new Error("INVALID_SECRET_HEADER");
        }
        const field = schema.find(
          (entry) =>
            entry.name === config.setting && entry.type === "secret"
        );
        if (!field) {
          throw new Error("SECRET_DENIED");
        }
        if (
          !field.egressHosts ||
          field.egressHosts.length === 0 ||
          !hostAllowed(url.hostname, field.egressHosts)
        ) {
          throw new Error("SECRET_HOST_DENIED");
        }
        const stored = context.installation.settings[config.setting];
        if (typeof stored !== "string" || stored.length === 0) {
          throw new Error("SECRET_NOT_CONFIGURED");
        }
        let plaintext: string;
        try {
          plaintext = await decryptSecret(
            this.#settingsSecret(),
            stored,
            this.#previousSettingsSecrets()
          );
        } catch {
          throw new Error("SECRET_DECRYPT_FAILED");
        }
        if (/[\r\n]/.test(plaintext)) {
          throw new Error("INVALID_SECRET_HEADER");
        }
        requestHeaders[headerName] = `${config.prefix ?? ""}${plaintext}`;
      }
    }

    const response = await fetch(url, {
      method: input.method ?? "GET",
      headers: requestHeaders,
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
