import type { PluginManifest } from "@edgecart/plugin-sdk";

import type {
  MarketplaceAttestationEnvelope,
  MarketplaceChannel,
} from "./attestation";
import type { MarketplaceRevocationBatch } from "./revocations";

export const MARKETPLACE_API_VERSION = 1 as const;
export const MARKETPLACE_CONTRACT_VERSION = "1.0.0" as const;
/** Major version of the wire contract; incompatible majors are rejected. */
export const MARKETPLACE_CONTRACT_MAJOR = 1 as const;

export const MARKETPLACE_SCOPES = [
  "catalog:read",
  "artifact:read",
  "updates:read",
  "revocations:read",
  "telemetry:write",
] as const;

export type MarketplaceScope = (typeof MARKETPLACE_SCOPES)[number];

export interface MarketplacePlatform {
  edgecart: string;
  plugin_api?: number;
  contract?: number;
}

export interface MarketplaceErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    request_id?: string;
  };
}

/** OAuth token endpoint errors use RFC 6749's flat error shape. */
export interface MarketplaceOAuthErrorBody {
  error: string;
  error_description?: string;
}

export type MarketplaceReleaseStatus =
  | "processing"
  | "published"
  | "rejected"
  | "quarantined"
  | "yanked"
  | "taken_down";

export interface MarketplacePublisherSummary {
  id: string;
  namespace: string;
  name: string;
  verified?: boolean;
  key_id?: string;
  key_fingerprint?: string;
}

export interface MarketplacePublisherDetail extends MarketplacePublisherSummary {
  public_key: string;
}

export const MARKETPLACE_CATALOG_SORTS = [
  "newest",
  "updated",
  "installs",
  "relevance",
] as const;
export type MarketplaceCatalogSort =
  (typeof MARKETPLACE_CATALOG_SORTS)[number];

export interface MarketplaceReleaseSummary {
  remote_release_id: string;
  version: string;
  channel: MarketplaceChannel;
  status: MarketplaceReleaseStatus;
  engines_edgecart: string | null;
  trust_hash: string;
  manifest_hash: string;
  bundle_hash: string;
  bundle_size: number;
  published_at: string | null;
  yanked_at: string | null;
}

export interface MarketplaceCatalogQuery {
  q?: string;
  category?: string;
  tag?: string;
  channel?: MarketplaceChannel;
  compat?: string;
  sort?: MarketplaceCatalogSort;
  cursor?: string;
  limit?: number;
}

export interface MarketplaceCatalogPublisher {
  id: string;
  slug: string;
  display_name: string;
}

export interface MarketplaceCatalogLatestRelease {
  remote_release_id: string;
  version: string;
  published_at: string | null;
  engines_edgecart: string | null;
  compatible: boolean;
}

export interface MarketplaceCatalogItem {
  listing_id: string;
  plugin_id: string;
  name: string;
  summary: string;
  publisher: MarketplaceCatalogPublisher;
  category: { slug: string; name: string } | null;
  tags: string[];
  icon_url: string | null;
  latest_release: MarketplaceCatalogLatestRelease | null;
  install_count: number;
  updated_at: string;
}

export interface MarketplaceCatalogResponse {
  items: MarketplaceCatalogItem[];
  next_cursor: string | null;
}

export interface MarketplacePluginDetail {
  plugin_id: string;
  listing_id: string;
  name: string;
  summary: string;
  readme_md: string;
  icon_url: string | null;
  screenshots: string[];
  publisher: {
    id: string;
    slug: string;
    display_name: string;
    verified: boolean;
  };
  category: { slug: string; name: string } | null;
  tags: string[];
  license_spdx: string;
  support_url: string | null;
  privacy_url: string | null;
  latest_release: {
    remote_release_id: string;
    version: string;
    published_at: string | null;
  } | null;
}

/** `GET /api/v1/instance/me`. */
export interface MarketplaceInstanceMe {
  connection: {
    id: string;
    instance_origin: string;
    store_id: string;
    store_label: string;
    status: string;
    scopes: string[];
    telemetry_enabled: boolean;
  };
  marketplace: {
    origin: string;
    contract_version: string;
  };
}

/** `GET /api/v1/instance/plugins/:pluginId`. */
export interface MarketplaceInstancePluginDetail {
  plugin_id: string;
  listing_id: string;
  name: string;
  summary: string;
  publisher: {
    id: string;
    slug: string;
    display_name: string;
    verified: boolean;
  };
  latest_release: {
    remote_release_id: string;
    version: string;
    published_at: string | null;
  } | null;
  versions: Array<{
    remote_release_id: string;
    version: string;
    status: MarketplaceReleaseStatus;
    channel: MarketplaceChannel;
  }>;
}

/** `GET /api/v1/plugins/:pluginId/versions`. */
export interface MarketplaceVersionsResponse {
  items: MarketplaceReleaseSummary[];
  next_cursor: string | null;
}

export interface MarketplaceReleaseMetadata {
  remote_release_id: string;
  listing_id: string;
  plugin_id: string;
  version: string;
  channel: MarketplaceChannel;
  status: MarketplaceReleaseStatus;
  manifest: PluginManifest;
  manifest_hash: string;
  trust_hash: string;
  bundle_hash: string;
  bundle_size: number;
  publisher: MarketplacePublisherDetail;
  publisher_signature: string;
  attestation: MarketplaceAttestationEnvelope;
  changelog?: string;
  published_at: string;
}

export interface MarketplaceReleasePreflight {
  release: MarketplaceReleaseMetadata;
  installable: boolean;
  blocked_reason?: string;
  recommended?: boolean;
}

export interface MarketplaceReleaseScanSummary {
  verdict: "pass" | "warn" | "block";
  ruleset: string;
  report_hash: string | null;
  findings_summary?: unknown;
}

export interface MarketplaceReleaseVersionResponse {
  release: MarketplaceReleaseMetadata & {
    scan?: MarketplaceReleaseScanSummary | null;
  };
}

export type MarketplaceUpdateStatus =
  | "update_available"
  | "up_to_date"
  | "revoked"
  | "incompatible"
  | "unknown";

export interface MarketplaceUpdateResult {
  plugin_id: string;
  current_version: string;
  status: MarketplaceUpdateStatus;
  reason: string;
  release: MarketplaceReleaseMetadata | null;
}

export interface MarketplaceUpdatesRequest {
  contract_version?: string;
  edgecart_version: string;
  store?: { id: string; label?: string };
  plugins: Array<{
    plugin_id: string;
    version: string;
    channel?: MarketplaceChannel;
    publisher_id?: string;
    trust_hash?: string;
    bundle_hash?: string;
  }>;
}

export interface MarketplaceUpdatesResponse {
  contract_version: string;
  checked_at: string;
  revocations_seq: number;
  results: MarketplaceUpdateResult[];
}

export interface MarketplaceDeviceAuthorizationRequest {
  client_id: string;
  instance_origin: string;
  store_id: string;
  store_label?: string;
  scopes?: string[];
  scope?: string | string[];
}

export interface MarketplaceDeviceAuthorizationResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

export interface MarketplaceConnectionSummary {
  id: string;
  marketplace_origin: string;
  instance_origin: string;
  store_id: string;
  store_label: string;
  status: string;
  scopes: string[];
}

export interface MarketplaceTokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  /** Omitted when the authorization server does not rotate refresh tokens. */
  refresh_token?: string;
  refresh_expires_in?: number;
  scope: string;
  connection: MarketplaceConnectionSummary;
  marketplace: {
    name: string;
    origin: string;
    contract_version: string;
  };
}

export interface MarketplaceHeartbeatRequest {
  platform: MarketplacePlatform;
  installs: Array<{
    plugin_id: string;
    version: string;
    status?: "active" | "disabled";
  }>;
}

export interface MarketplaceKeySet {
  issuer: string;
  contract_version: string;
  keys: Array<{
    kid: string;
    public_key: string;
    alg: "Ed25519";
    status: "active" | "next" | "retired" | "revoked";
    not_before: string | null;
    not_after: string | null;
  }>;
}

/** Wire payload for `/api/v1/instance/revocations`. */
export interface MarketplaceRevocationsResponse {
  batch: MarketplaceRevocationBatch;
  signature: string;
}
