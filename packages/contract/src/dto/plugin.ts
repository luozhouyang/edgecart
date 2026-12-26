import type { CommerceRule, CommerceRuleKind } from "../common/commerce-rules";
import type {
  PluginManifestDocument,
  PluginSettings,
} from "../common/data";

export type PluginReleaseSource = "local" | "marketplace";

export interface PluginReleaseDTO {
  id: string;
  pluginId: string;
  version: string;
  manifest: PluginManifestDocument;
  trustHash: string;
  manifestHash: string | null;
  source: PluginReleaseSource;
  bundleKey: string;
  bundleHash: string;
  signature: string | null;
  publisherId: string | null;
  reviewStatus: string;
  publishedAt: string;
  yankedAt: string | null;
  marketplaceOrigin: string | null;
  marketplaceReleaseId: string | null;
  marketplaceListingId: string | null;
  marketplacePublisherId: string | null;
  marketplacePublisherNamespace: string | null;
  marketplaceAttestation: string | null;
  marketplaceAttestationKid: string | null;
  marketplaceAttestationSignature: string | null;
  marketplacePublishedAt: string | null;
  marketplaceRevokedAt: string | null;
  marketplaceRevocationSeq: number | null;
  yankSource: "operator" | "publisher" | "marketplace" | null;
  yankReason: string | null;
}

export interface PluginInstallationDTO {
  id: string;
  storeId: string;
  releaseId: string;
  pluginId: string;
  version: string;
  status: string;
  channel: "stable" | "prerelease";
  grantedCapabilities: string[];
  trustHash: string;
  settings: PluginSettings;
  installedBy: string | null;
  lastError: string | null;
  disabledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PluginInvocationDTO {
  id: string;
  requestId: string | null;
  storeId: string;
  installId: string;
  pluginId: string;
  pluginVersion: string;
  hook: string;
  status: string;
  durationMs: number | null;
  cpuMs: number | null;
  subRequests: number | null;
  errorCode: string | null;
  createdAt: string;
}

export interface PluginDeliveryDTO {
  id: string;
  storeId: string;
  installationId: string;
  eventId: string;
  eventType: string;
  status: string;
  attempts: number;
  nextAttemptAt: string;
  lastAttemptAt: string | null;
  deliveredAt: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PluginPublisherDTO {
  id: string;
  name: string;
  email: string | null;
  homepage: string | null;
  publicKey: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface PluginPublisherKeyDTO {
  id: string;
  publisherId: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface PluginReviewDTO {
  id: string;
  releaseId: string;
  status: string;
  reviewerId: string | null;
  note: string | null;
  createdAt: string;
}

export interface CommerceRuleSetDTO {
  id: string;
  storeId: string;
  kind: CommerceRuleKind;
  version: number;
  status: string;
  rules: CommerceRule[];
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PluginUsageDTO {
  installId: string;
  storeId: string;
  period: string;
  invocations: number;
  errors: number;
  updatedAt: string;
}
