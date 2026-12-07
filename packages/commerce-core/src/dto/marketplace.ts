import type { InferSelectModel } from "drizzle-orm";
import type {
  MarketplaceConnectPollDTO,
  MarketplaceConnectStartDTO,
  MarketplaceConnectionDTO,
  MarketplaceUpdateDTO,
} from "@edgecart/contract";
import type {
  pluginMarketplaceUpdate,
  storeMarketplaceConnection,
} from "../schemas/marketplace";

export type MarketplaceConnectionRow = InferSelectModel<
  typeof storeMarketplaceConnection
>;
export type MarketplaceUpdateRow = InferSelectModel<
  typeof pluginMarketplaceUpdate
>;

export function toMarketplaceConnectionDTO(
  row: MarketplaceConnectionRow
): MarketplaceConnectionDTO {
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
