import type { InferSelectModel } from "drizzle-orm";
import type {
  MarketplaceConnectPollDTO,
  MarketplaceConnectStartDTO,
  MarketplaceConnectionDTO,
  MarketplaceRevocationDTO,
  MarketplaceUpdateDTO,
} from "@edgecart/contract";
import type {
  pluginMarketplaceRevocation,
  pluginMarketplaceUpdate,
  storeMarketplaceConnection,
} from "../schemas/marketplace";

export type MarketplaceConnectionRow = InferSelectModel<
  typeof storeMarketplaceConnection
>;
export type MarketplaceUpdateRow = InferSelectModel<
  typeof pluginMarketplaceUpdate
>;
export type MarketplaceRevocationRow = InferSelectModel<
  typeof pluginMarketplaceRevocation
>;

export function toMarketplaceConnectionDTO(
  row: MarketplaceConnectionRow,
  options: { resetRequired?: boolean; now?: Date } = {}
): MarketplaceConnectionDTO {
  const now = options.now ?? new Date();
  // Revocations are the marketplace kill switch. If the feed is not being
  // polled (inactive connection or three missed intervals), the UI must warn
  // that installed marketplace plugins may still be running. We deliberately
  // do not auto-disable them: that would turn a transient network failure into
  // a storefront outage, and the operator needs the audit trail.
  //
  // `lastSyncAt` is shared with update checks, so it cannot answer whether
  // revocations are fresh. A brand-new connection gets one sync interval of
  // grace from creation instead of warning immediately.
  const lastRevocationContact = row.lastRevocationSyncAt ?? row.createdAt;
  const revocationStale =
    row.status !== "active" ||
    lastRevocationContact.getTime() + row.syncIntervalMinutes * 3 * 60_000 <
      now.getTime();
  return {
    id: row.id,
    storeId: row.storeId,
    marketplaceOrigin: row.marketplaceOrigin,
    remoteConnectionId: row.remoteConnectionId ?? null,
    status: row.status,
    scopes: row.scopes,
    telemetryEnabled: row.telemetryEnabled,
    syncIntervalMinutes: row.syncIntervalMinutes,
    lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
    nextSyncAt: row.nextSyncAt ? row.nextSyncAt.toISOString() : null,
    lastError: row.lastError ?? null,
    resetRequired: options.resetRequired ?? false,
    revocationStale,
    connectedBy: row.connectedBy ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toMarketplaceConnectStartDTO(input: {
  attemptId: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string | null;
  expiresAt: Date;
  intervalSeconds: number;
}): MarketplaceConnectStartDTO {
  return {
    attemptId: input.attemptId,
    userCode: input.userCode,
    verificationUri: input.verificationUri,
    verificationUriComplete: input.verificationUriComplete,
    expiresAt: input.expiresAt.toISOString(),
    intervalSeconds: input.intervalSeconds,
  };
}

export function toMarketplaceConnectPollDTO(input: {
  status: MarketplaceConnectPollDTO["status"];
  intervalSeconds: number;
  connection: MarketplaceConnectionRow | null;
}): MarketplaceConnectPollDTO {
  return {
    status: input.status,
    intervalSeconds: input.intervalSeconds,
    connection: input.connection
      ? toMarketplaceConnectionDTO(input.connection)
      : null,
  };
}

export function toMarketplaceUpdateDTO(
  row: MarketplaceUpdateRow
): MarketplaceUpdateDTO {
  return {
    id: row.id,
    storeId: row.storeId,
    pluginId: row.pluginId,
    installationId: row.installationId ?? null,
    currentReleaseId: row.currentReleaseId ?? null,
    currentVersion: row.currentVersion,
    availableReleaseId: row.availableReleaseId ?? null,
    availableVersion: row.availableVersion ?? null,
    channel: row.channel,
    updateKind: row.updateKind,
    trustChanged: row.trustChanged,
    newCapabilities: row.newCapabilities,
    blockedReason: row.blockedReason ?? null,
    status: row.status,
    discoveredAt: row.discoveredAt.toISOString(),
    checkedAt: row.checkedAt.toISOString(),
    dismissedAt: row.dismissedAt ? row.dismissedAt.toISOString() : null,
  };
}

export function toMarketplaceRevocationDTO(
  row: MarketplaceRevocationRow
): MarketplaceRevocationDTO {
  return {
    id: row.id,
    storeId: row.storeId,
    marketplaceOrigin: row.marketplaceOrigin,
    seq: row.seq,
    remoteReleaseId: row.remoteReleaseId,
    pluginId: row.pluginId,
    version: row.version,
    action: row.action,
    reasonCode: row.reasonCode ?? null,
    reason: row.reason ?? null,
    effectiveAt: row.effectiveAt ? row.effectiveAt.toISOString() : null,
    receivedAt: row.receivedAt.toISOString(),
    appliedAt: row.appliedAt ? row.appliedAt.toISOString() : null,
    status: row.status,
  };
}
