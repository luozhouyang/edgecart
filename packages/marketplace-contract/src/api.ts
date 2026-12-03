import type { MetadataValue } from "@edgecart/commerce-core";

import type { PluginManifest } from "@edgecart/plugin-sdk";
import type {
  MarketplaceAttestationEnvelope,
  MarketplaceChannel,
} from "./attestation";
import type { MarketplaceRevocationBatch } from "./revocations";

export const MARKETPLACE_API_VERSION = 1 as const;
export const MARKETPLACE_CONTRACT_VERSION = 1 as const;

export type MarketplaceScope =
  | "catalog:read"
  | "artifact:read"
  | "updates:read"
  | "revocations:read"
  | "telemetry:write";

export interface MarketplacePlatform {
  edgecart: string;
  plugin_api?: number;
  contract?: number;
}

export interface MarketplaceErrorBody {
  error: {
    code: string;
    message: string;
    details?: MetadataValue;
  };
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

export interface MarketplaceReleaseSummary {
  remote_release_id: string;
  listing_id: string;
  plugin_id: string;
  version: string;
  channel: MarketplaceChannel;
  status: MarketplaceReleaseStatus;
  trust_hash: string;
  bundle_hash: string;
  bundle_size?: number;
  engines?: { edgecart?: string };
  published_at: string;
}

export interface MarketplaceCatalogQuery {
  q?: string;
  category?: string;
  tag?: string;
  channel?: MarketplaceChannel;
  compat?: string;
  sort?: "recent" | "installs" | "name";
  cursor?: string;
  limit?: number;
}

export interface MarketplaceCatalogItem {
  plugin_id: string;
  listing_id: string;
  name: string;
  summary: string;
  publisher: MarketplacePublisherSummary;
  categories: string[];
  tags: string[];
  latest: MarketplaceReleaseSummary | null;
  pricing: { model: "free" | "paid"; price_cents?: number; currency?: string };
  install_count?: number;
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
  icon_url?: string;
  screenshots: string[];
  publisher: MarketplacePublisherSummary;
  categories: string[];
  tags: string[];
  latest_release: MarketplaceReleaseSummary | null;
  versions?: MarketplaceReleaseSummary[];
  pricing: { model: "free" | "paid"; price_cents?: number; currency?: string };
  support_url?: string;
  privacy_url?: string;
  license_spdx?: string;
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

export interface MarketplaceUpdateItem {
  plugin_id: string;
  current_status: string;
  release: MarketplaceReleaseMetadata;
  reason: "newer" | "prerelease" | "channel";
}

export interface MarketplaceUpdatesRequest {
  platform: MarketplacePlatform;
  items: Array<{
    plugin_id: string;
    version: string;
    channel?: MarketplaceChannel;
  }>;
}

export interface MarketplaceUpdatesResponse {
  updates: MarketplaceUpdateItem[];
  revocations: MarketplaceRevocationBatch;
}

export interface MarketplaceDeviceAuthorizationRequest {
  client_id: string;
  instance_origin: string;
  store_id: string;
  store_label: string;
  scope: string;
}

export interface MarketplaceDeviceAuthorizationResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval: number;
}

export interface MarketplaceConnectionSummary {
  id: string;
  instance_origin: string;
  store_id: string;
  store_label?: string;
}

export interface MarketplaceTokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  refresh_expires_in: number;
  scope: string;
  connection: MarketplaceConnectionSummary;
  marketplace: {
    origin: string;
    api_version: number;
    contract_version: number;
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
  marketplace: string;
  contract_version: number;
  keys: Array<{
    kid: string;
    public_key: string;
    alg: "Ed25519";
    status: "active" | "next" | "retired" | "revoked";
    not_before?: string;
    not_after?: string;
  }>;
}

/** Wire payload for `/api/v1/instance/revocations`. */
export interface MarketplaceRevocationsResponse {
  batch: MarketplaceRevocationBatch;
  signature: string;
}
