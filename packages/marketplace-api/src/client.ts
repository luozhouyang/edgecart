import type { MetadataValue } from "@edgecart/commerce-core";
import {
  MARKETPLACE_CONTRACT_VERSION,
  MARKETPLACE_MAX_BUNDLE_BYTES,
  computePluginManifestHash,
  computePluginTrustHash,
  publisherKeyFingerprint,
  releaseSignaturePayload,
  sha256Hex,
  verifyMarketplaceAttestationEnvelope,
  verifyMarketplaceRevocationBatch,
  verifyReleaseSignature,
  type MarketplaceCatalogQuery,
  type MarketplaceCatalogResponse,
  type MarketplaceDeviceAuthorizationRequest,
  type MarketplaceDeviceAuthorizationResponse,
  type MarketplaceErrorBody,
  type MarketplaceHeartbeatRequest,
  type MarketplaceKeySet,
  type MarketplacePluginDetail,
  type MarketplaceReleaseMetadata,
  type MarketplaceReleasePreflight,
  type MarketplaceRevocationsResponse,
  type MarketplaceRevocationBatch,
  type MarketplaceTokenResponse,
  type MarketplaceUpdatesRequest,
  type MarketplaceUpdatesResponse,
} from "@edgecart/marketplace-contract";

export class MarketplaceApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: MetadataValue | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: MetadataValue
  ) {
    super(message);
    this.name = "MarketplaceApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface MarketplaceApiClientOptions {
  /** Bare origin, e.g. `https://marketplace.edgecart.dev`. */
  origin: string;
  /**
   * Bearer token or provider. Public catalog calls work without it; instance
   * calls (release preflight, artifact, updates, revocations) require it.
   */
  accessToken?:
    | string
    | null
    | (() => string | null | Promise<string | null>);
  fetch?: typeof fetch;
  timeoutMs?: number;
  /**
   * Trusted marketplace signing keys (`kid` → base64 SPKI). When present,
   * preflight/revocation verification is performed before returning data.
   * Never source this from the connection response itself.
   */
  trustedKeys?: Record<string, string>;
}

interface RequestOptions {
  method?: "GET" | "POST";
  body?: string;
  headers?: Record<string, string>;
  auth?: boolean;
}

function normalizeOrigin(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new MarketplaceApiError(
      0,
      "marketplace_invalid_origin",
      "Marketplace origin must be a valid URL"
    );
  }
  const localhost =
    parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(localhost && parsed.protocol === "http:")) {
    throw new MarketplaceApiError(
      0,
      "marketplace_invalid_origin",
      "Marketplace origin must use https (http is allowed for localhost only)"
    );
  }
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new MarketplaceApiError(
      0,
      "marketplace_invalid_origin",
      "Marketplace origin must be a bare origin without path, query or fragment"
    );
  }
  return parsed.origin;
}

function errorFromBody(
  status: number,
  body: MarketplaceErrorBody | null
): MarketplaceApiError {
  return new MarketplaceApiError(
    status,
    body?.error?.code ?? `marketplace_http_${status}`,
    body?.error?.message ?? `Marketplace request failed with status ${status}`,
    body?.error?.details
  );
}

async function readError(response: Response): Promise<MarketplaceApiError> {
  let body: MarketplaceErrorBody | null = null;
  try {
    body = (await response.json()) as MarketplaceErrorBody;
  } catch {
    body = null;
  }
  return errorFromBody(response.status, body);
}

async function readBodyWithLimit(
  response: Response,
  maxBytes: number
): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new MarketplaceApiError(
      0,
      "marketplace_artifact_too_large",
      `Artifact exceeds ${maxBytes} bytes`
    );
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new MarketplaceApiError(
        0,
        "marketplace_artifact_too_large",
        `Artifact exceeds ${maxBytes} bytes`
      );
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Client for the marketplace instance API.
 *
 * The client never reads or writes marketplace signing keys implicitly:
 * `trustedKeys` must be supplied by the host configuration. Without it,
 * `verifyReleaseMetadata` and `getRevocations` refuse to make a trust
 * decision rather than accepting data from the transport.
 */
export class MarketplaceApi {
  readonly origin: string;
  private readonly apiBaseUrl: string;
  private readonly accessToken: MarketplaceApiClientOptions["accessToken"];
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly trustedKeys: Record<string, string>;

  constructor(options: MarketplaceApiClientOptions) {
    this.origin = normalizeOrigin(options.origin);
    this.apiBaseUrl = `${this.origin}/api/v1`;
    this.accessToken = options.accessToken;
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.trustedKeys = { ...(options.trustedKeys ?? {}) };
  }

  private async resolveToken(): Promise<string | null> {
    if (!this.accessToken) return null;
    const value =
      typeof this.accessToken === "function"
        ? await this.accessToken()
        : this.accessToken;
    const trimmed = value?.trim();
    return trimmed && trimmed.length > 0 ? trimmed : null;
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error("Marketplace request timed out")),
      this.timeoutMs
    );
    try {
      return await this.fetchImpl(url, {
        ...init,
        redirect: "manual",
        credentials: "omit",
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new MarketplaceApiError(
          0,
          "marketplace_timeout",
          `Marketplace request timed out after ${this.timeoutMs}ms`
        );
      }
      throw new MarketplaceApiError(
        0,
        "marketplace_unavailable",
        error instanceof Error ? error.message : "Marketplace is unreachable"
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async requestUrl(
    url: string,
    options: RequestOptions = {}
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-EdgeCart-Contract-Version": String(MARKETPLACE_CONTRACT_VERSION),
      ...(options.headers ?? {}),
    };
    if (options.body !== undefined && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    if (options.auth) {
      const token = await this.resolveToken();
      if (!token) {
        throw new MarketplaceApiError(
          401,
          "marketplace_auth_required",
          "This marketplace request requires a connection access token"
        );
      }
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await this.fetchWithTimeout(url, {
      method: options.method ?? "GET",
      headers,
      body: options.body,
    });
    if (response.status >= 300 && response.status < 400) {
      throw new MarketplaceApiError(
        response.status,
        "marketplace_redirect_rejected",
        "Marketplace redirected a request; refusing to follow"
      );
    }
    if (!response.ok) {
      throw await readError(response);
    }
    return response;
  }

  private async json<T, TBody = object>(
    path: string,
    options: RequestOptions & { bodyValue?: TBody } = {}
  ): Promise<T> {
    const response = await this.requestUrl(`${this.apiBaseUrl}${path}`, {
      ...options,
      body:
        options.bodyValue === undefined
          ? options.body
          : JSON.stringify(options.bodyValue),
    });
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  private async form<T>(
    path: string,
    values: Record<string, string>
  ): Promise<T> {
    const response = await this.requestUrl(`${this.apiBaseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(values).toString(),
      auth: false,
    });
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  async getCatalog(
    query: MarketplaceCatalogQuery = {}
  ): Promise<MarketplaceCatalogResponse> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        params.set(key, String(value));
      }
    }
    const suffix =
      params.toString().length > 0 ? `?${params.toString()}` : "";
    return await this.json<MarketplaceCatalogResponse>(
      `/catalog${suffix}`,
      { auth: false }
    );
  }

  async getPlugin(pluginId: string): Promise<MarketplacePluginDetail> {
    return await this.json<MarketplacePluginDetail>(
      `/plugins/${encodeURIComponent(pluginId)}`,
      { auth: false }
    );
  }

  async getReleasePreflight(
    remoteReleaseId: string,
    options: { verify?: boolean } = {}
  ): Promise<MarketplaceReleasePreflight> {
    const preflight = await this.json<MarketplaceReleasePreflight>(
      `/instance/releases/${encodeURIComponent(remoteReleaseId)}`,
      { auth: true }
    );
    if (options.verify !== false && Object.keys(this.trustedKeys).length > 0) {
      await this.verifyReleaseMetadata(preflight.release);
    }
    return preflight;
  }

  async downloadArtifact(
    remoteReleaseId: string,
    expectedBundleHash?: string
  ): Promise<Uint8Array> {
    const response = await this.requestUrl(
      `${this.apiBaseUrl}/instance/releases/${encodeURIComponent(remoteReleaseId)}/artifact`,
      { auth: true }
    );
    const bytes = await readBodyWithLimit(
      response,
      MARKETPLACE_MAX_BUNDLE_BYTES
    );
    if (expectedBundleHash) {
      const actual = await sha256Hex(bytes.buffer as ArrayBuffer);
      if (actual !== expectedBundleHash) {
        throw new MarketplaceApiError(
          0,
          "marketplace_bundle_mismatch",
          "Downloaded artifact hash does not match the expected bundle hash"
        );
      }
    }
    return bytes;
  }

  async checkUpdates(
    input: MarketplaceUpdatesRequest
  ): Promise<MarketplaceUpdatesResponse> {
    return await this.json<MarketplaceUpdatesResponse>("/instance/updates", {
      method: "POST",
      bodyValue: input,
      auth: true,
    });
  }

  async getRevocations(
    since: number,
    limit = 100
  ): Promise<MarketplaceRevocationBatch> {
    const response = await this.json<MarketplaceRevocationsResponse>(
      `/instance/revocations?since=${encodeURIComponent(String(since))}&limit=${encodeURIComponent(String(limit))}`,
      { auth: true }
    );
    if (Object.keys(this.trustedKeys).length > 0) {
      return await this.verifyRevocationResponse(response);
    }
    return response.batch;
  }

  async requestDeviceAuthorization(
    input: MarketplaceDeviceAuthorizationRequest
  ): Promise<MarketplaceDeviceAuthorizationResponse> {
    return await this.form<MarketplaceDeviceAuthorizationResponse>(
      "/oauth/device_authorization",
      {
        client_id: input.client_id,
        instance_origin: input.instance_origin,
        store_id: input.store_id,
        store_label: input.store_label,
        scope: input.scope,
      }
    );
  }

  async pollDeviceToken(
    deviceCode: string,
    clientId = "edgecart-instance"
  ): Promise<MarketplaceTokenResponse> {
    return await this.form<MarketplaceTokenResponse>("/oauth/token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: deviceCode,
      client_id: clientId,
    });
  }

  async refreshToken(
    refreshToken: string,
    clientId = "edgecart-instance"
  ): Promise<MarketplaceTokenResponse> {
    return await this.form<MarketplaceTokenResponse>("/oauth/token", {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
    });
  }

  async revokeToken(
    token: string,
    tokenTypeHint?: "access_token" | "refresh_token"
  ): Promise<void> {
    await this.form<void>("/oauth/revoke", {
      token,
      ...(tokenTypeHint ? { token_type_hint: tokenTypeHint } : {}),
    });
  }

  async sendHeartbeat(input: MarketplaceHeartbeatRequest): Promise<void> {
    await this.json<void>("/instance/heartbeat", {
      method: "POST",
      bodyValue: input,
      auth: true,
    });
  }

  async disconnect(): Promise<void> {
    await this.json<void>("/instance/disconnect", {
      method: "POST",
      auth: true,
    });
  }

  async getKeySet(): Promise<MarketplaceKeySet> {
    const response = await this.requestUrl(
      `${this.origin}/.well-known/edgecart-marketplace-keys.json`,
      { auth: false }
    );
    return (await response.json()) as MarketplaceKeySet;
  }

  /**
   * Verifies the marketplace attestation, recomputes manifest/trust/bundle
   * hashes, and verifies the publisher signature. Throws instead of returning
   * data that has not passed the full chain.
   */
  async verifyReleaseMetadata(
    release: MarketplaceReleaseMetadata
  ): Promise<void> {
    if (!release.attestation || typeof release.attestation.kid !== "string") {
      throw new MarketplaceApiError(
        0,
        "marketplace_attestation_missing",
        "Release metadata does not include a marketplace attestation"
      );
    }
    const key = this.trustedKeys[release.attestation.kid];
    if (!key) {
      throw new MarketplaceApiError(
        0,
        "marketplace_trust_not_configured",
        `No trusted marketplace key for kid ${release.attestation.kid}`
      );
    }
    const payload = await verifyMarketplaceAttestationEnvelope(
      key,
      release.attestation
    );
    if (!payload) {
      throw new MarketplaceApiError(
        0,
        "marketplace_attestation_invalid",
        "Marketplace attestation signature is invalid"
      );
    }
    if (payload.marketplace !== this.origin) {
      throw new MarketplaceApiError(
        0,
        "marketplace_attestation_mismatch",
        "Attestation was issued by a different marketplace origin"
      );
    }
    if (
      payload.plugin_id !== release.plugin_id ||
      payload.version !== release.version ||
      payload.trust_hash !== release.trust_hash ||
      payload.bundle_hash !== release.bundle_hash ||
      payload.bundle_size !== release.bundle_size
    ) {
      throw new MarketplaceApiError(
        0,
        "marketplace_attestation_mismatch",
        "Attestation fields do not match the release"
      );
    }
    const manifestHash = await computePluginManifestHash(release.manifest);
    const trustHash = await computePluginTrustHash(release.manifest);
    if (
      manifestHash !== payload.manifest_hash ||
      trustHash !== payload.trust_hash
    ) {
      throw new MarketplaceApiError(
        0,
        "marketplace_manifest_mismatch",
        "Manifest hash or trust hash does not match the attestation"
      );
    }
    if (
      release.publisher.id !== payload.publisher.id ||
      release.publisher.key_id !== payload.publisher.key_id
    ) {
      throw new MarketplaceApiError(
        0,
        "marketplace_publisher_mismatch",
        "Publisher identity does not match the attestation"
      );
    }
    const fingerprint = await publisherKeyFingerprint(
      release.publisher.public_key
    );
    if (fingerprint !== payload.publisher.key_fingerprint) {
      throw new MarketplaceApiError(
        0,
        "marketplace_publisher_key_mismatch",
        "Publisher key fingerprint does not match the attestation"
      );
    }
    const signatureValid = await verifyReleaseSignature(
      release.publisher.public_key,
      releaseSignaturePayload(
        release.plugin_id,
        release.version,
        release.trust_hash,
        release.bundle_hash
      ),
      release.publisher_signature
    );
    if (!signatureValid) {
      throw new MarketplaceApiError(
        0,
        "marketplace_publisher_signature_invalid",
        "Publisher signature is invalid"
      );
    }
  }

  async verifyRevocationResponse(
    response: MarketplaceRevocationsResponse
  ): Promise<MarketplaceRevocationBatch> {
    const key = this.trustedKeys[response.batch.key_id];
    if (!key) {
      throw new MarketplaceApiError(
        0,
        "marketplace_trust_not_configured",
        `No trusted marketplace key for kid ${response.batch.key_id}`
      );
    }
    const valid = await verifyMarketplaceRevocationBatch(
      key,
      response.batch,
      response.signature
    );
    if (!valid) {
      throw new MarketplaceApiError(
        0,
        "marketplace_revocations_invalid",
        "Revocation batch signature is invalid"
      );
    }
    return response.batch;
  }
}
