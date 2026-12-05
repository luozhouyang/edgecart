import type { MetadataValue } from "@edgecart/contract";
import {
  MARKETPLACE_CONTRACT_MAJOR,
  MARKETPLACE_CONTRACT_VERSION,
  MARKETPLACE_MAX_BUNDLE_BYTES,
  computePluginManifestHash,
  computePluginTrustHash,
  isEdgecartCompatible,
  parseMarketplaceCheckpointEnvelope,
  parsePluginManifest,
  publisherKeyFingerprint,
  releaseSignaturePayload,
  sha256Hex,
  verifyMarketplaceAttestationEnvelope,
  verifyMarketplaceCheckpoint,
  verifyMarketplaceRevocationBatch,
  verifyReleaseSignature,
  type MarketplaceCatalogQuery,
  type MarketplaceCatalogResponse,
  type MarketplaceDeviceAuthorizationRequest,
  type MarketplaceDeviceAuthorizationResponse,
  type MarketplaceErrorBody,
  type MarketplaceHeartbeatRequest,
  type MarketplaceInstanceMe,
  type MarketplaceInstancePluginDetail,
  type MarketplaceKeySet,
  type MarketplaceOAuthErrorBody,
  type MarketplaceCheckpointEnvelope,
  type MarketplacePluginDetail,
  type MarketplaceReleaseMetadata,
  type MarketplaceReleasePreflight,
  type MarketplaceReleaseVersionResponse,
  type MarketplaceRevocationsResponse,
  type MarketplaceRevocationBatch,
  type MarketplaceTokenResponse,
  type MarketplaceUpdatesRequest,
  type MarketplaceUpdatesResponse,
  type MarketplaceVersionsResponse,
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
    body?.error?.details as MetadataValue | undefined
  );
}

async function readError(response: Response): Promise<MarketplaceApiError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (
    body !== null &&
    typeof body === "object" &&
    typeof (body as MarketplaceOAuthErrorBody).error === "string"
  ) {
    const oauth = body as MarketplaceOAuthErrorBody;
    return new MarketplaceApiError(
      response.status,
      oauth.error,
      oauth.error_description ?? oauth.error
    );
  }
  return errorFromBody(response.status, body as MarketplaceErrorBody | null);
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

  private assertContractVersion(version: string | undefined): void {
    const major = version?.split(".")[0];
    if (major !== String(MARKETPLACE_CONTRACT_MAJOR)) {
      throw new MarketplaceApiError(
        0,
        "marketplace_contract_incompatible",
        `Marketplace contract ${version ?? "unknown"} is incompatible with this EdgeCart instance`
      );
    }
  }

  private querySuffix<T extends object>(query: T): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        params.set(key, String(value));
      }
    }
    return params.toString().length > 0 ? `?${params.toString()}` : "";
  }

  private assertTrustedKeysConfigured(operation: string): void {
    if (Object.keys(this.trustedKeys).length === 0) {
      throw new MarketplaceApiError(
        0,
        "marketplace_trust_not_configured",
        `Marketplace trusted keys are required for ${operation}`
      );
    }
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

  async getInstanceMe(): Promise<MarketplaceInstanceMe> {
    const response = await this.json<MarketplaceInstanceMe>("/instance/me", {
      auth: true,
    });
    this.assertContractVersion(response.marketplace.contract_version);
    return response;
  }

  async getInstanceCatalog(
    query: MarketplaceCatalogQuery = {}
  ): Promise<MarketplaceCatalogResponse> {
    return await this.json<MarketplaceCatalogResponse>(
      `/instance/catalog${this.querySuffix(query)}`,
      { auth: true }
    );
  }

  async getInstancePlugin(
    pluginId: string,
    options: { includeUnavailable?: boolean } = {}
  ): Promise<MarketplaceInstancePluginDetail> {
    const suffix = options.includeUnavailable ? "?include_unavailable=1" : "";
    return await this.json<MarketplaceInstancePluginDetail>(
      `/instance/plugins/${encodeURIComponent(pluginId)}${suffix}`,
      { auth: true }
    );
  }

  async getVersions(pluginId: string): Promise<MarketplaceVersionsResponse> {
    return await this.json<MarketplaceVersionsResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/versions`,
      { auth: false }
    );
  }

  async getReleaseVersion(
    pluginId: string,
    version: string
  ): Promise<MarketplaceReleaseVersionResponse> {
    return await this.json<MarketplaceReleaseVersionResponse>(
      `/plugins/${encodeURIComponent(pluginId)}/versions/${encodeURIComponent(version)}`,
      { auth: false }
    );
  }

  async getReleasePreflight(
    remoteReleaseId: string,
    options: { compat?: string; verify?: boolean; edgecartVersion?: string } = {}
  ): Promise<MarketplaceReleasePreflight> {
    if (options.verify !== false) {
      this.assertTrustedKeysConfigured("release preflight");
    }
    const suffix = options.compat
      ? `?compat=${encodeURIComponent(options.compat)}`
      : "";
    const preflight = await this.json<MarketplaceReleasePreflight>(
      `/instance/releases/${encodeURIComponent(remoteReleaseId)}${suffix}`,
      { auth: true }
    );
    if (options.verify === false) return preflight;
    await this.verifyReleaseMetadata(preflight.release, {
      edgecartVersion: options.edgecartVersion ?? options.compat,
    });
    return preflight;
  }

  async getChangelog(
    remoteReleaseId: string
  ): Promise<{ release_id: string; markdown: string }> {
    return await this.json<{ release_id: string; markdown: string }>(
      `/instance/releases/${encodeURIComponent(remoteReleaseId)}/changelog`,
      { auth: true }
    );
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
    const response = await this.json<MarketplaceUpdatesResponse>(
      "/instance/updates",
      {
        method: "POST",
        bodyValue: input,
        auth: true,
      }
    );
    this.assertContractVersion(response.contract_version);
    return response;
  }

  async getRevocations(
    since: number,
    limit = 100,
    options: { verify?: boolean; epoch?: number } = {}
  ): Promise<MarketplaceRevocationBatch> {
    if (options.verify !== false) {
      this.assertTrustedKeysConfigured("revocations");
    }
    const params = new URLSearchParams({
      since: String(since),
      limit: String(limit),
    });
    if (options.epoch !== undefined) {
      // The server compares this with its feed lineage and replays from zero
      // when a restore or epoch bump made the cursor incomparable.
      params.set("epoch", String(options.epoch));
    }
    const response = await this.json<MarketplaceRevocationsResponse>(
      `/instance/revocations?${params.toString()}`,
      { auth: true }
    );
    if (options.verify === false) return response.batch;
    return await this.verifyRevocationResponse(response);
  }

  async getCheckpoint(): Promise<MarketplaceCheckpointEnvelope> {
    this.assertTrustedKeysConfigured("transparency checkpoint");
    const raw = await this.json<unknown>("/log/checkpoint", { auth: false });
    const envelope = parseMarketplaceCheckpointEnvelope(raw);
    const key = this.trustedKeys[envelope.checkpoint.key_id];
    if (!key) {
      throw new MarketplaceApiError(
        0,
        "marketplace_trust_not_configured",
        `No trusted marketplace key for kid ${envelope.checkpoint.key_id}`
      );
    }
    const valid = await verifyMarketplaceCheckpoint(
      key,
      envelope.checkpoint,
      envelope.signature
    );
    if (!valid) {
      throw new MarketplaceApiError(
        0,
        "marketplace_checkpoint_invalid",
        "Marketplace checkpoint signature is invalid"
      );
    }
    if (envelope.checkpoint.marketplace !== this.origin) {
      throw new MarketplaceApiError(
        0,
        "marketplace_checkpoint_mismatch",
        "Checkpoint was issued by a different marketplace origin"
      );
    }
    return envelope;
  }

  async getLogEntries(
    since = 0,
    limit = 100
  ): Promise<{ items: unknown[] }> {
    return await this.json<{ items: unknown[] }>(
      `/log/entries?since=${encodeURIComponent(String(since))}&limit=${encodeURIComponent(String(limit))}`,
      { auth: false }
    );
  }

  async requestDeviceAuthorization(
    input: MarketplaceDeviceAuthorizationRequest
  ): Promise<MarketplaceDeviceAuthorizationResponse> {
    const values: Record<string, string> = {
      client_id: input.client_id,
      instance_origin: input.instance_origin,
      store_id: input.store_id,
    };
    if (input.store_label) values.store_label = input.store_label;
    const scopes = Array.isArray(input.scopes)
      ? input.scopes
      : input.scopes
        ? [input.scopes]
        : Array.isArray(input.scope)
          ? input.scope
          : input.scope
            ? input.scope.split(/\s+/).filter(Boolean)
            : [];
    if (scopes.length > 0) values.scope = scopes.join(" ");
    return await this.form<MarketplaceDeviceAuthorizationResponse>(
      "/oauth/device_authorization",
      values
    );
  }

  async pollDeviceToken(
    deviceCode: string,
    clientId = "edgecart-instance"
  ): Promise<MarketplaceTokenResponse> {
    const response = await this.form<MarketplaceTokenResponse>(
      "/oauth/token",
      {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
        client_id: clientId,
      }
    );
    this.assertContractVersion(response.marketplace.contract_version);
    return response;
  }

  async refreshToken(
    refreshToken: string,
    clientId = "edgecart-instance"
  ): Promise<MarketplaceTokenResponse> {
    const response = await this.form<MarketplaceTokenResponse>(
      "/oauth/token",
      {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
      }
    );
    this.assertContractVersion(response.marketplace.contract_version);
    return response;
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
    const keySet = (await response.json()) as MarketplaceKeySet;
    this.assertContractVersion(keySet.contract_version);
    return keySet;
  }

  /**
   * Verifies the marketplace attestation, recomputes manifest/trust/bundle
   * hashes, and verifies the publisher signature. Throws instead of returning
   * data that has not passed the full chain.
   */
  async verifyReleaseMetadata(
    release: MarketplaceReleaseMetadata,
    options: { edgecartVersion?: string } = {}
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
      payload.listing_id !== release.listing_id ||
      payload.channel !== release.channel ||
      payload.trust_hash !== release.trust_hash ||
      payload.bundle_hash !== release.bundle_hash ||
      payload.bundle_size !== release.bundle_size ||
      payload.publisher.namespace !== release.publisher.namespace
    ) {
      throw new MarketplaceApiError(
        0,
        "marketplace_attestation_mismatch",
        "Attestation fields do not match the release"
      );
    }
    let manifest: ReturnType<typeof parsePluginManifest>;
    try {
      // Parse before hashing: stableStringify recurses, so an untrusted deep
      // manifest must hit the depth/node guard first.
      manifest = parsePluginManifest(release.manifest);
    } catch (error) {
      throw new MarketplaceApiError(
        0,
        "marketplace_manifest_invalid",
        error instanceof Error ? error.message : "Release manifest is invalid"
      );
    }
    if (manifest.version !== release.version) {
      throw new MarketplaceApiError(
        0,
        "marketplace_manifest_mismatch",
        "Manifest version does not match the release version"
      );
    }
    if (manifest.id !== release.plugin_id) {
      throw new MarketplaceApiError(
        0,
        "marketplace_manifest_mismatch",
        "Manifest id does not match the release plugin id"
      );
    }
    if (
      !manifest.id.startsWith(`${release.publisher.namespace}.`)
    ) {
      throw new MarketplaceApiError(
        0,
        "marketplace_namespace_mismatch",
        "Plugin id is outside the publisher namespace"
      );
    }
    if (
      manifest.publisher?.id !== undefined &&
      manifest.publisher.id !== release.publisher.namespace
    ) {
      throw new MarketplaceApiError(
        0,
        "marketplace_publisher_mismatch",
        "Manifest publisher id does not match the release publisher"
      );
    }
    if (
      manifest.publisher?.name !== undefined &&
      manifest.publisher.name !== release.publisher.name
    ) {
      throw new MarketplaceApiError(
        0,
        "marketplace_publisher_mismatch",
        "Manifest publisher name does not match the release publisher"
      );
    }
    if (
      options.edgecartVersion !== undefined &&
      !isEdgecartCompatible(manifest, options.edgecartVersion)
    ) {
      throw new MarketplaceApiError(
        0,
        "marketplace_incompatible",
        `Release does not accept EdgeCart ${options.edgecartVersion}`
      );
    }
    const manifestHash = await computePluginManifestHash(manifest);
    const trustHash = await computePluginTrustHash(manifest);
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
    if (response.batch.marketplace !== this.origin) {
      throw new MarketplaceApiError(
        0,
        "marketplace_revocation_mismatch",
        "Revocation batch was issued by a different marketplace origin"
      );
    }
    return response.batch;
  }
}
