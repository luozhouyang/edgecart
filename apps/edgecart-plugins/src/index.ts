import { WorkerEntrypoint } from "cloudflare:workers";
import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  CommerceError,
  isCommerceError,
  pluginInvocation,
  toPluginInvocationDTO,
  type CommerceDatabase,
  type PluginInstallationDTO,
  type PluginInvocationDTO,
  type PluginReleaseDTO,
} from "@edgecart/commerce-core";
import {
  decodeBase64,
  enforcePluginRateLimit,
  publishRegistryRelease,
  verifyPublisherApiKey,
} from "@edgecart/plugin-registry";
import {
  PluginManifestError,
  parsePluginManifest,
  type PluginHook,
} from "@edgecart/plugin-sdk";
import {
  DynamicWorkerRunner,
  installPluginRelease,
  invokeAdminInteraction,
  invokePluginHook,
  listPluginInstallations,
  listPluginReleases,
  publishPluginRelease,
  reencryptPluginInstallationSecrets,
  setPluginInstallationEnabled,
  uninstallPlugin,
  updatePluginInstallationSettings,
  upgradePluginInstallation,
  getPluginInstallation,
  getPluginRelease,
  type InvocationSubject,
  type PluginBridgeEnv,
} from "@edgecart/plugin-runtime";

export { PluginHost } from "@edgecart/plugin-runtime";

export interface PluginKernelEnv extends PluginBridgeEnv {
  PLUGIN_BUNDLES: R2Bucket;
  LOADER: WorkerLoader;
  PLUGIN_COMPATIBILITY_DATE?: string;
  /** Optional dedicated key; falls back to TOKEN_SECRET with HKDF separation. */
  PLUGIN_ENCRYPTION_KEY?: string;
  /** Comma-separated prior keys used to decrypt during a rotation. */
  PLUGIN_ENCRYPTION_KEY_PREVIOUS?: string;
}

interface HookInvocationInput {
  storeId: string;
  hook: PluginHook;
  payload: unknown;
  installId?: string;
  context: {
    requestId: string;
    locale?: string;
    currency?: string;
    actor?: { type: "admin" | "customer" | "system"; id?: string };
  };
  subject?: InvocationSubject;
}

interface UpgradeInstallInput {
  storeId: string;
  installId: string;
  releaseId: string;
  trustHash: string;
  grantedCapabilities: string[];
  actorId?: string;
}

interface AdminInteractionInput {
  storeId: string;
  installId: string;
  actorId: string;
  requestId: string;
  interaction: Parameters<typeof invokeAdminInteraction>[0]["interaction"];
}

const MAX_BUNDLE_BYTES = 10 * 1024 * 1024;
// Base64 inflates by 4/3; leave room for the manifest and JSON envelope.
const MAX_REQUEST_BYTES = Math.ceil((MAX_BUNDLE_BYTES * 4) / 3) + 64 * 1024;
const V1_RATE_WINDOW_MS = 60_000;
const V1_PUBLISH_LIMIT = 30;
const V1_READ_LIMIT = 120;

async function v1RateLimitBucket(
  route: string,
  publisherId: string
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${route}:${publisherId}`)
  );
  return `${route}:${[...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
}

function rateLimited(retryAfterSeconds: number): Response {
  return Response.json(
    { error: { type: "rate_limited", message: "Too many requests" } },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfterSeconds),
        "Cache-Control": "no-store",
      },
    }
  );
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function db(env: PluginKernelEnv): CommerceDatabase {
  return drizzle(env.DB) as unknown as CommerceDatabase;
}

function errorResponse(error: unknown): Response {
  if (error instanceof PluginManifestError) {
    return Response.json(
      { error: { type: "invalid_data", message: error.message } },
      { status: 400 }
    );
  }
  if (isCommerceError(error)) {
    // Map the two public-API semantics that differ from the app's defaults:
    // a duplicate release is 409 and a suspended/forbidden publisher is 403.
    const status =
      error.type === "duplicate_error"
        ? 409
        : error.type === "not_allowed"
          ? 403
          : error.status;
    return Response.json(
      { error: { type: error.type, message: error.message } },
      { status }
    );
  }
  console.error("Unhandled plugin registry API error", error);
  return Response.json(
    { error: { type: "unknown_error", message: "Internal Server Error" } },
    { status: 500 }
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readRequestBody(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) {
    throw new CommerceError("invalid_data", "Request body is too large");
  }
  let text = "";
  if (request.body) {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_REQUEST_BYTES) {
        await reader.cancel();
        throw new CommerceError("invalid_data", "Request body is too large");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CommerceError("invalid_data", "Request body must be valid JSON");
  }
  if (!isRecord(parsed)) {
    throw new CommerceError("invalid_data", "Request body must be an object");
  }
  return parsed;
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

function unauthorized(message: string): Response {
  return Response.json(
    { error: { type: "unauthorized", message } },
    { status: 401, headers: { "WWW-Authenticate": "Bearer" } }
  );
}

/**
 * Plugin kernel RPC surface. It is called only through a service binding from
 * the app Worker; store authorization is enforced by the caller before it
 * reaches this entrypoint.
 *
 * The kernel also exposes `/v1` for external publishers. Those routes use
 * publisher API keys instead of the service binding. Registry administration
 * (publisher create/revoke, review, yank) is a separate platform-admin surface
 * on the app Worker gated by `PLATFORM_ADMIN_EMAILS`.
 */
export default class PluginKernel extends WorkerEntrypoint<PluginKernelEnv> {
  private settingsSecret(): string {
    return this.env.PLUGIN_ENCRYPTION_KEY || this.env.TOKEN_SECRET;
  }

  private previousSettingsSecrets(): string[] {
    return (this.env.PLUGIN_ENCRYPTION_KEY_PREVIOUS ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
  }

  async fetch(request: Request): Promise<Response> {
    try {
      const response = await this.handleFetch(request);
      if (new URL(request.url).pathname.startsWith("/v1/")) {
        response.headers.set("Cache-Control", "no-store");
      }
      return response;
    } catch (error) {
      const response = errorResponse(error);
      if (new URL(request.url).pathname.startsWith("/v1/")) {
        response.headers.set("Cache-Control", "no-store");
      }
      return response;
    }
  }

  private async handleFetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/" && request.method === "GET") {
      return Response.json({
        status: "ok",
        service: "edgecart-plugins",
      });
    }

    if (url.pathname === "/v1/releases") {
      if (request.method !== "POST") {
        return Response.json(
          { error: { type: "invalid_request", message: "Method not allowed" } },
          { status: 405, headers: { Allow: "POST" } }
        );
      }
      // Authenticate before consuming a rate-limit bucket. An unauthenticated
      // co-tenant on a shared NAT address must not be able to exhaust a
      // publisher's quota, and anonymous requests must not cause D1 writes.
      const auth = await this.authenticatePublisher(request);
      if (!auth.ok) return auth.response;
      const bucket = await v1RateLimitBucket(
        url.pathname,
        auth.publisherId
      );
      const limited = await enforcePluginRateLimit(this.env.DB, bucket, {
        limit: V1_PUBLISH_LIMIT,
        windowMs: V1_RATE_WINDOW_MS,
      });
      if (!limited.allowed) {
        return rateLimited(limited.retryAfterSeconds);
      }
      return await this.publishExternalRelease(request, auth);
    }

    if (url.pathname === "/v1/publishers/me") {
      if (request.method !== "GET") {
        return Response.json(
          { error: { type: "invalid_request", message: "Method not allowed" } },
          { status: 405, headers: { Allow: "GET" } }
        );
      }
      const auth = await this.authenticatePublisher(request);
      if (!auth.ok) return auth.response;
      const bucket = await v1RateLimitBucket(
        url.pathname,
        auth.publisherId
      );
      const limited = await enforcePluginRateLimit(this.env.DB, bucket, {
        limit: V1_READ_LIMIT,
        windowMs: V1_RATE_WINDOW_MS,
      });
      if (!limited.allowed) {
        return rateLimited(limited.retryAfterSeconds);
      }
      return this.publisherMe(auth);
    }

    return Response.json(
      { error: { type: "not_found", message: "Not Found" } },
      { status: 404 }
    );
  }

  private async authenticatePublisher(
    request: Request
  ): Promise<
    | { ok: true; publisherId: string; publisherName: string }
    | { ok: false; response: Response }
  > {
    const rawKey = bearerToken(request);
    if (!rawKey) {
      return {
        ok: false,
        response: unauthorized("A publisher API key is required"),
      };
    }
    const verification = await verifyPublisherApiKey(db(this.env), rawKey);
    if (verification.status === "invalid") {
      return { ok: false, response: unauthorized("Invalid publisher API key") };
    }
    if (verification.status === "suspended") {
      return {
        ok: false,
        response: Response.json(
          {
            error: {
              type: "not_allowed",
              message: "Publisher is suspended",
            },
          },
          { status: 403 }
        ),
      };
    }
    return {
      ok: true,
      publisherId: verification.publisher.id,
      publisherName: verification.publisher.name,
    };
  }

  private publisherMe(auth: {
    publisherId: string;
    publisherName: string;
  }): Response {
    return Response.json({
      publisher: {
        id: auth.publisherId,
        name: auth.publisherName,
        status: "active",
      },
    });
  }

  private async publishExternalRelease(
    request: Request,
    auth: { publisherId: string; publisherName: string }
  ): Promise<Response> {
    const body = await readRequestBody(request);
    const allowed = new Set([
      "manifest",
      "bundle",
      "bundle_base64",
      "signature",
    ]);
    for (const key of Object.keys(body)) {
      if (!allowed.has(key)) {
        throw new CommerceError(
          "invalid_data",
          `Unknown request field: ${key}`
        );
      }
    }

    const bundleRaw = body.bundle_base64 ?? body.bundle;
    if (typeof bundleRaw !== "string" || bundleRaw.length === 0) {
      throw new CommerceError(
        "invalid_data",
        "bundle_base64 must be a base64 string"
      );
    }
    let bundleBytes: Uint8Array;
    try {
      bundleBytes = decodeBase64(bundleRaw);
    } catch {
      throw new CommerceError("invalid_data", "bundle_base64 is malformed");
    }
    if (bundleBytes.byteLength > MAX_BUNDLE_BYTES) {
      throw new CommerceError(
        "invalid_data",
        `Plugin bundle exceeds ${MAX_BUNDLE_BYTES} bytes`
      );
    }

    const manifest = parsePluginManifest(body.manifest);
    if (
      body.signature !== undefined &&
      (typeof body.signature !== "string" || body.signature.length > 8192)
    ) {
      throw new CommerceError(
        "invalid_data",
        "signature must be a base64 string of at most 8192 characters"
      );
    }
    const bundleHash = await sha256Hex(bundleBytes.buffer as ArrayBuffer);
    const bundleKey = `bundles/${manifest.id}/${manifest.version}/${bundleHash}.js`;

    // The key is content-addressed. Never overwrite or delete an object here:
    // a retried publish of an existing version, or two concurrent retries,
    // must not remove the bundle that installed stores are still running.
    // An upload that never reaches an approved release is an unreachable
    // orphan, which is cheaper and safer than a deletion race.
    const existing = await this.env.PLUGIN_BUNDLES.head(bundleKey);
    if (!existing) {
      await this.env.PLUGIN_BUNDLES.put(bundleKey, bundleBytes, {
        httpMetadata: { contentType: "application/javascript" },
      });
    }

    const release = await publishRegistryRelease({
      db: db(this.env),
      manifest,
      bundleKey,
      bundleHash,
      publisherId: auth.publisherId,
      signature: typeof body.signature === "string" ? body.signature : "",
    });
    return Response.json({ plugin_release: release }, { status: 201 });
  }

  async listReleases(
    pluginId?: string,
    limit?: number
  ): Promise<PluginReleaseDTO[]> {
    return await listPluginReleases(db(this.env), pluginId, limit);
  }

  async getRelease(releaseId: string): Promise<PluginReleaseDTO> {
    return await getPluginRelease(db(this.env), releaseId);
  }

  async publishRelease(input: {
    manifest: unknown;
    bundleKey: string;
    bundleHash: string;
    signature?: string | null;
    publisherId?: string | null;
  }): Promise<PluginReleaseDTO> {
    // A release records only a bundle reference; verify the object exists and
    // matches the declared hash so a typo or tampered upload cannot become an
    // installable release.
    const object = await this.env.PLUGIN_BUNDLES.get(input.bundleKey);
    if (!object) {
      throw new CommerceError("not_found", "Plugin bundle not found");
    }
    if (object.size > MAX_BUNDLE_BYTES) {
      throw new CommerceError(
        "invalid_data",
        `Plugin bundle exceeds ${MAX_BUNDLE_BYTES} bytes`
      );
    }
    const digest = await sha256Hex(await object.arrayBuffer());
    if (digest !== input.bundleHash.toLowerCase()) {
      throw new CommerceError(
        "conflict",
        "Bundle hash does not match the uploaded object"
      );
    }

    // Publisher releases go through registry review: active publisher,
    // signature over the canonical payload, then `pending` review. Operator
    // service-binding publishes stay approved for backward compatibility.
    if (input.publisherId) {
      return await publishRegistryRelease({
        db: db(this.env),
        manifest: input.manifest,
        bundleKey: input.bundleKey,
        bundleHash: input.bundleHash,
        signature: input.signature ?? "",
        publisherId: input.publisherId,
      });
    }

    return await publishPluginRelease({
      db: db(this.env),
      manifest: input.manifest,
      bundleKey: input.bundleKey,
      bundleHash: input.bundleHash,
      signature: input.signature ?? null,
      publisherId: null,
    });
  }

  async listInstalls(storeId: string): Promise<PluginInstallationDTO[]> {
    const installations = await listPluginInstallations(db(this.env), storeId);
    // Migrate pre-encryption secret rows while the admin is listing them.
    for (const installation of installations) {
      await reencryptPluginInstallationSecrets(
        db(this.env),
        storeId,
        installation.id,
        this.settingsSecret(),
        this.previousSettingsSecrets()
      );
    }
    return installations;
  }

  async getInstall(
    storeId: string,
    installId: string
  ): Promise<PluginInstallationDTO> {
    const installation = await getPluginInstallation(
      db(this.env),
      storeId,
      installId
    );
    await reencryptPluginInstallationSecrets(
      db(this.env),
      storeId,
      installId,
      this.settingsSecret(),
      this.previousSettingsSecrets()
    );
    return installation;
  }

  async install(input: {
    storeId: string;
    releaseId: string;
    grantedCapabilities: string[];
    trustHash: string;
    actorId?: string;
  }): Promise<PluginInstallationDTO> {
    await this.assertBundleAvailable(input.releaseId);
    return await installPluginRelease({
      db: db(this.env),
      ...input,
    });
  }

  private async assertBundleAvailable(releaseId: string): Promise<void> {
    const release = await getPluginRelease(db(this.env), releaseId);
    const object = await this.env.PLUGIN_BUNDLES.head(release.bundle_key);
    if (!object) {
      throw new CommerceError(
        "conflict",
        "Plugin bundle is missing; the release cannot be installed"
      );
    }
    if (object.size > MAX_BUNDLE_BYTES) {
      throw new CommerceError(
        "conflict",
        `Plugin bundle exceeds ${MAX_BUNDLE_BYTES} bytes`
      );
    }
  }

  async upgradeInstall(
    input: UpgradeInstallInput
  ): Promise<PluginInstallationDTO> {
    await this.assertBundleAvailable(input.releaseId);
    return await upgradePluginInstallation({
      db: db(this.env),
      storeId: input.storeId,
      installId: input.installId,
      releaseId: input.releaseId,
      trustHash: input.trustHash,
      grantedCapabilities: input.grantedCapabilities,
      actorId: input.actorId,
      secretKey: this.settingsSecret(),
      previousSecretKeys: this.previousSettingsSecrets(),
    });
  }

  async setEnabled(
    storeId: string,
    installId: string,
    enabled: boolean,
    actorId?: string
  ): Promise<PluginInstallationDTO> {
    return await setPluginInstallationEnabled(
      db(this.env),
      storeId,
      installId,
      enabled,
      actorId
    );
  }

  async updateSettings(
    storeId: string,
    installId: string,
    settings: unknown,
    actorId?: string
  ): Promise<PluginInstallationDTO> {
    return await updatePluginInstallationSettings(
      db(this.env),
      storeId,
      installId,
      settings,
      actorId,
      this.settingsSecret(),
      this.previousSettingsSecrets()
    );
  }

  async uninstall(
    storeId: string,
    installId: string,
    actorId?: string
  ): Promise<PluginInstallationDTO> {
    return await uninstallPlugin(
      db(this.env),
      storeId,
      installId,
      actorId
    );
  }

  async listInvocations(
    storeId: string,
    installId: string,
    limit = 50
  ): Promise<PluginInvocationDTO[]> {
    const rows = await db(this.env)
      .select()
      .from(pluginInvocation)
      .where(
        and(
          eq(pluginInvocation.storeId, storeId),
          eq(pluginInvocation.installId, installId)
        )
      )
      .orderBy(desc(pluginInvocation.createdAt))
      .limit(Math.min(Math.max(limit, 1), 100));
    return rows.map(toPluginInvocationDTO);
  }

  private runner(): DynamicWorkerRunner {
    const exports = this.ctx.exports as unknown as {
      PluginHost?: (options: {
        props: { pluginId: string };
      }) => Fetcher;
    };
    if (!exports.PluginHost) {
      throw new CommerceError(
        "unexpected_state",
        "PluginHost entrypoint is not exported"
      );
    }

    return new DynamicWorkerRunner({
      loader: this.env.LOADER,
      bundles: this.env.PLUGIN_BUNDLES,
      compatibilityDate: this.env.PLUGIN_COMPATIBILITY_DATE,
      hostFor: (pluginId) =>
        exports.PluginHost!({ props: { pluginId } }),
    });
  }

  async invokeHook(input: HookInvocationInput): Promise<unknown> {
    return await invokePluginHook({
      db: db(this.env),
      storeId: input.storeId,
      hook: input.hook,
      payload: input.payload,
      context: input.context,
      subject: input.subject,
      installId: input.installId,
      runner: this.runner(),
      tokenSecret: this.env.TOKEN_SECRET,
    });
  }

  async invokeAdminInteraction(
    input: AdminInteractionInput
  ): Promise<Awaited<ReturnType<typeof invokeAdminInteraction>>> {
    return await invokeAdminInteraction({
      db: db(this.env),
      storeId: input.storeId,
      installId: input.installId,
      actorId: input.actorId,
      requestId: input.requestId,
      interaction: input.interaction,
      runner: this.runner(),
      tokenSecret: this.env.TOKEN_SECRET,
    });
  }
}
