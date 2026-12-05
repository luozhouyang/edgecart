export type MarketplaceConnectionStatus =
  | "active"
  | "reauth_required"
  | "revoked"
  | "disconnected";

export interface MarketplaceConnectionDTO {
  id: string;
  storeId: string;
  marketplaceOrigin: string;
  remoteConnectionId: string | null;
  status: MarketplaceConnectionStatus;
  scopes: string[];
  telemetryEnabled: boolean;
  syncIntervalMinutes: number;
  lastSyncAt: string | null;
  nextSyncAt: string | null;
  lastError: string | null;
  /** The configured origin differs from this connection's origin. */
  resetRequired: boolean;
  /**
   * Revocation sync has not run recently enough to trust that installed
   * marketplace plugins are still allowed to run.
   */
  revocationStale: boolean;
  connectedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MarketplaceConnectStartDTO {
  attemptId: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string | null;
  expiresAt: string;
  intervalSeconds: number;
}

export interface MarketplaceConnectPollDTO {
  status: "pending" | "connected" | "denied" | "expired" | "cancelled";
  intervalSeconds: number;
  connection: MarketplaceConnectionDTO | null;
}

export type MarketplaceUpdateKind =
  | "upgrade"
  | "revoked"
  | "incompatible";

export type MarketplaceUpdateStatus =
  | "available"
  | "dismissed"
  | "applied"
  | "superseded"
  | "blocked";

export interface MarketplaceUpdateDTO {
  id: string;
  storeId: string;
  pluginId: string;
  installationId: string | null;
  currentReleaseId: string | null;
  currentVersion: string;
  availableReleaseId: string | null;
  availableVersion: string | null;
  channel: string;
  updateKind: MarketplaceUpdateKind;
  trustChanged: boolean;
  newCapabilities: string[];
  blockedReason: string | null;
  status: MarketplaceUpdateStatus;
  discoveredAt: string;
  checkedAt: string;
  dismissedAt: string | null;
}

export type MarketplaceRevocationStatus =
  | "pending"
  | "applied"
  | "ignored"
  | "failed";

export interface MarketplaceRevocationDTO {
  id: string;
  storeId: string;
  marketplaceOrigin: string;
  seq: number;
  remoteReleaseId: string;
  pluginId: string;
  version: string;
  action: string;
  reasonCode: string | null;
  reason: string | null;
  effectiveAt: string | null;
  receivedAt: string;
  appliedAt: string | null;
  status: MarketplaceRevocationStatus;
}
