import type { InferSelectModel } from "drizzle-orm";
import type {
  CommerceRuleSetDTO,
  PluginDeliveryDTO,
  PluginInstallationDTO,
  PluginInvocationDTO,
  PluginPublisherDTO,
  PluginPublisherKeyDTO,
  PluginReleaseDTO,
  PluginReviewDTO,
  PluginUsageDTO,
} from "@edgecart/contract";
import type {
  commerceRuleSet,
  pluginDelivery,
  pluginInstallation,
  pluginInvocation,
  pluginPublisher,
  pluginPublisherKey,
  pluginRelease,
  pluginReview,
  pluginUsage,
} from "../schemas/plugin";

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
export type CommerceRuleSetRow = InferSelectModel<typeof commerceRuleSet>;
export type PluginUsageRow = InferSelectModel<typeof pluginUsage>;

export function toPluginReleaseDTO(
  row: PluginReleaseRow
): PluginReleaseDTO {
  return {
    id: row.id,
    pluginId: row.pluginId,
    version: row.version,
    manifest: row.manifest,
    trustHash: row.trustHash,
    manifestHash: row.manifestHash ?? null,
    source: row.source ?? "local",
    bundleKey: row.bundleKey,
    bundleHash: row.bundleHash,
    signature: row.signature ?? null,
    publisherId: row.publisherId ?? null,
    reviewStatus: row.reviewStatus,
    publishedAt: row.publishedAt.toISOString(),
    yankedAt: row.yankedAt ? row.yankedAt.toISOString() : null,
    marketplaceOrigin: row.marketplaceOrigin ?? null,
    marketplaceReleaseId: row.marketplaceReleaseId ?? null,
    marketplaceListingId: row.marketplaceListingId ?? null,
    marketplacePublisherId: row.marketplacePublisherId ?? null,
    marketplacePublisherNamespace:
      row.marketplacePublisherNamespace ?? null,
    marketplaceAttestation: row.marketplaceAttestation
      ? JSON.stringify(row.marketplaceAttestation)
      : null,
    marketplaceAttestationKid: row.marketplaceAttestationKid ?? null,
    marketplaceAttestationSignature:
      row.marketplaceAttestationSignature ?? null,
    marketplacePublishedAt: row.marketplacePublishedAt
      ? row.marketplacePublishedAt.toISOString()
      : null,
    marketplaceRevokedAt: row.marketplaceRevokedAt
      ? row.marketplaceRevokedAt.toISOString()
      : null,
    marketplaceRevocationSeq: row.marketplaceRevocationSeq ?? null,
    yankSource: row.yankSource ?? null,
    yankReason: row.yankReason ?? null,
  };
}

export function toPluginInstallationDTO(
  row: PluginInstallationRow
): PluginInstallationDTO {
  return {
    id: row.id,
    storeId: row.storeId,
    releaseId: row.releaseId,
    pluginId: row.pluginId,
    version: row.version,
    status: row.status,
    channel: row.channel ?? "stable",
    grantedCapabilities: row.grantedCapabilities,
    trustHash: row.trustHash,
    settings: row.settings,
    installedBy: row.installedBy ?? null,
    lastError: row.lastError ?? null,
    disabledAt: row.disabledAt ? row.disabledAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPluginInvocationDTO(
  row: PluginInvocationRow
): PluginInvocationDTO {
  return {
    id: row.id,
    requestId: row.requestId ?? null,
    storeId: row.storeId,
    installId: row.installId,
    pluginId: row.pluginId,
    pluginVersion: row.pluginVersion,
    hook: row.hook,
    status: row.status,
    durationMs: row.durationMs ?? null,
    cpuMs: row.cpuMs ?? null,
    subRequests: row.subRequests ?? null,
    errorCode: row.errorCode ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toPluginDeliveryDTO(
  row: PluginDeliveryRow
): PluginDeliveryDTO {
  return {
    id: row.id,
    storeId: row.storeId,
    installationId: row.installationId,
    eventId: row.eventId,
    eventType: row.eventType,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt.toISOString(),
    lastAttemptAt: row.lastAttemptAt
      ? row.lastAttemptAt.toISOString()
      : null,
    deliveredAt: row.deliveredAt
      ? row.deliveredAt.toISOString()
      : null,
    error: row.error ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPluginPublisherDTO(
  row: PluginPublisherRow
): PluginPublisherDTO {
  return {
    id: row.id,
    name: row.name,
    email: row.email ?? null,
    homepage: row.homepage ?? null,
    publicKey: row.publicKey,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPluginPublisherKeyDTO(
  row: PluginPublisherKeyRow
): PluginPublisherKeyDTO {
  return {
    id: row.id,
    publisherId: row.publisherId,
    name: row.name,
    prefix: row.prefix,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
  };
}

export function toPluginReviewDTO(row: PluginReviewRow): PluginReviewDTO {
  return {
    id: row.id,
    releaseId: row.releaseId,
    status: row.status,
    reviewerId: row.reviewerId ?? null,
    note: row.note ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toCommerceRuleSetDTO(
  row: CommerceRuleSetRow
): CommerceRuleSetDTO {
  return {
    id: row.id,
    storeId: row.storeId,
    kind: row.kind,
    version: row.version,
    status: row.status,
    rules: row.rules,
    createdBy: row.createdBy ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toPluginUsageDTO(row: PluginUsageRow): PluginUsageDTO {
  return {
    installId: row.installId,
    storeId: row.storeId,
    period: row.period,
    invocations: row.invocations,
    errors: row.errors,
    updatedAt: row.updatedAt.toISOString(),
  };
}
