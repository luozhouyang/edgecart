import type { InferSelectModel } from "drizzle-orm";
import type {
  merchantRuleSet,
  pluginDelivery,
  pluginInstallation,
  pluginInvocation,
  pluginPublisher,
  pluginPublisherKey,
  pluginRelease,
  pluginReview,
  pluginUsage,
} from "../schemas/plugin";
import type {
  PluginManifestDocument,
  PluginSettings,
} from "../common/data";
import type { MerchantRule } from "../common/merchant-rules";

export type PluginReleaseRow = InferSelectModel<typeof pluginRelease>;
export type PluginInstallationRow = InferSelectModel<
  typeof pluginInstallation
>;
export type PluginInvocationRow = InferSelectModel<typeof pluginInvocation>;
export type PluginDeliveryRow = InferSelectModel<typeof pluginDelivery>;
export type PluginPublisherRow = InferSelectModel<typeof pluginPublisher>;
export type PluginPublisherKeyRow = InferSelectModel<
  typeof pluginPublisherKey
>;
export type PluginReviewRow = InferSelectModel<typeof pluginReview>;
export type MerchantRuleSetRow = InferSelectModel<typeof merchantRuleSet>;
export type PluginUsageRow = InferSelectModel<typeof pluginUsage>;

export interface PluginReleaseDTO {
  id: string;
  plugin_id: string;
  version: string;
  manifest: PluginManifestDocument;
  trust_hash: string;
  bundle_key: string;
  bundle_hash: string;
  signature: string | null;
  publisher_id: string | null;
  review_status: string;
  published_at: string;
  yanked_at: string | null;
}

export interface PluginInstallationDTO {
  id: string;
  store_id: string;
  release_id: string;
  plugin_id: string;
  version: string;
  status: string;
  granted_capabilities: string[];
  trust_hash: string;
  settings: PluginSettings;
  installed_by: string | null;
  last_error: string | null;
  disabled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface PluginInvocationDTO {
  id: string;
  request_id: string | null;
  store_id: string;
  install_id: string;
  plugin_id: string;
  plugin_version: string;
  hook: string;
  status: string;
  duration_ms: number | null;
  cpu_ms: number | null;
  sub_requests: number | null;
  error_code: string | null;
  created_at: string;
}

export interface PluginDeliveryDTO {
  id: string;
  store_id: string;
  installation_id: string;
  event_id: string;
  event_type: string;
  status: string;
  attempts: number;
  next_attempt_at: string;
  last_attempt_at: string | null;
  delivered_at: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export function toPluginReleaseDTO(
  row: PluginReleaseRow
): PluginReleaseDTO {
  return {
    id: row.id,
    plugin_id: row.pluginId,
    version: row.version,
    manifest: row.manifest,
    trust_hash: row.trustHash,
    bundle_key: row.bundleKey,
    bundle_hash: row.bundleHash,
    signature: row.signature ?? null,
    publisher_id: row.publisherId ?? null,
    review_status: row.reviewStatus,
    published_at: row.publishedAt.toISOString(),
    yanked_at: row.yankedAt ? row.yankedAt.toISOString() : null,
  };
}

export function toPluginInstallationDTO(
  row: PluginInstallationRow
): PluginInstallationDTO {
  return {
    id: row.id,
    store_id: row.storeId,
    release_id: row.releaseId,
    plugin_id: row.pluginId,
    version: row.version,
    status: row.status,
    granted_capabilities: row.grantedCapabilities,
    trust_hash: row.trustHash,
    settings: row.settings,
    installed_by: row.installedBy ?? null,
    last_error: row.lastError ?? null,
    disabled_at: row.disabledAt ? row.disabledAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toPluginInvocationDTO(
  row: PluginInvocationRow
): PluginInvocationDTO {
  return {
    id: row.id,
    request_id: row.requestId ?? null,
    store_id: row.storeId,
    install_id: row.installId,
    plugin_id: row.pluginId,
    plugin_version: row.pluginVersion,
    hook: row.hook,
    status: row.status,
    duration_ms: row.durationMs ?? null,
    cpu_ms: row.cpuMs ?? null,
    sub_requests: row.subRequests ?? null,
    error_code: row.errorCode ?? null,
    created_at: row.createdAt.toISOString(),
  };
}

export function toPluginDeliveryDTO(
  row: PluginDeliveryRow
): PluginDeliveryDTO {
  return {
    id: row.id,
    store_id: row.storeId,
    installation_id: row.installationId,
    event_id: row.eventId,
    event_type: row.eventType,
    status: row.status,
    attempts: row.attempts,
    next_attempt_at: row.nextAttemptAt.toISOString(),
    last_attempt_at: row.lastAttemptAt
      ? row.lastAttemptAt.toISOString()
      : null,
    delivered_at: row.deliveredAt
      ? row.deliveredAt.toISOString()
      : null,
    error: row.error ?? null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export interface PluginPublisherDTO {
  id: string;
  name: string;
  email: string | null;
  homepage: string | null;
  public_key: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface PluginPublisherKeyDTO {
  id: string;
  publisher_id: string;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface PluginReviewDTO {
  id: string;
  release_id: string;
  status: string;
  reviewer_id: string | null;
  note: string | null;
  created_at: string;
}

export interface MerchantRuleSetDTO {
  id: string;
  store_id: string;
  version: number;
  status: string;
  rules: MerchantRule[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PluginUsageDTO {
  install_id: string;
  store_id: string;
  period: string;
  invocations: number;
  errors: number;
  updated_at: string;
}

export function toPluginPublisherDTO(
  row: PluginPublisherRow
): PluginPublisherDTO {
  return {
    id: row.id,
    name: row.name,
    email: row.email ?? null,
    homepage: row.homepage ?? null,
    public_key: row.publicKey,
    status: row.status,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toPluginPublisherKeyDTO(
  row: PluginPublisherKeyRow
): PluginPublisherKeyDTO {
  return {
    id: row.id,
    publisher_id: row.publisherId,
    name: row.name,
    prefix: row.prefix,
    created_at: row.createdAt.toISOString(),
    last_used_at: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    revoked_at: row.revokedAt ? row.revokedAt.toISOString() : null,
  };
}

export function toPluginReviewDTO(row: PluginReviewRow): PluginReviewDTO {
  return {
    id: row.id,
    release_id: row.releaseId,
    status: row.status,
    reviewer_id: row.reviewerId ?? null,
    note: row.note ?? null,
    created_at: row.createdAt.toISOString(),
  };
}

export function toMerchantRuleSetDTO(
  row: MerchantRuleSetRow
): MerchantRuleSetDTO {
  return {
    id: row.id,
    store_id: row.storeId,
    version: row.version,
    status: row.status,
    rules: row.rules,
    created_by: row.createdBy ?? null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function toPluginUsageDTO(row: PluginUsageRow): PluginUsageDTO {
  return {
    install_id: row.installId,
    store_id: row.storeId,
    period: row.period,
    invocations: row.invocations,
    errors: row.errors,
    updated_at: row.updatedAt.toISOString(),
  };
}
