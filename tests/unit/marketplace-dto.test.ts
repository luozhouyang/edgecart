import { describe, expect, test } from "vitest";

import { toMarketplaceConnectionDTO } from "../../packages/commerce-core/src/dto/marketplace.ts";
import type { MarketplaceConnectionRow } from "../../packages/commerce-core/src/dto/marketplace.ts";

const NOW = new Date("2026-12-05T12:00:00.000Z");

function connection(
  overrides: Partial<MarketplaceConnectionRow> = {}
): MarketplaceConnectionRow {
  return {
    id: "mpconn_test",
    storeId: "str_test",
    marketplaceOrigin: "https://marketplace.test",
    remoteConnectionId: "mpconn_remote",
    status: "active",
    scopes: ["revocations:read"],
    accessTokenCipher: null,
    refreshTokenCipher: null,
    accessExpiresAt: null,
    refreshExpiresAt: null,
    refreshLockUntil: null,
    revocationCursor: 0,
    revocationEpoch: 0,
    telemetryEnabled: false,
    syncIntervalMinutes: 15,
    lastSyncAt: new Date(NOW.getTime() - 5 * 60_000),
    lastRevocationSyncAt: new Date(NOW.getTime() - 5 * 60_000),
    nextSyncAt: new Date(NOW.getTime() + 10 * 60_000),
    lastError: null,
    connectedBy: null,
    createdAt: new Date(NOW.getTime() - 60 * 60_000),
    updatedAt: NOW,
    ...overrides,
  };
}

describe("marketplace connection staleness", () => {
  test("a recently revocation-synced active connection is not stale", () => {
    expect(
      toMarketplaceConnectionDTO(connection(), { now: NOW }).revocationStale
    ).toBe(false);
  });

  test("a recent update sync does not hide a stale revocation feed", () => {
    const stale = connection({
      lastSyncAt: new Date(NOW.getTime() - 60_000),
      lastRevocationSyncAt: new Date(NOW.getTime() - 46 * 60_000),
    });
    expect(
      toMarketplaceConnectionDTO(stale, { now: NOW }).revocationStale
    ).toBe(true);
  });

  test("a new connection gets a grace period before it is stale", () => {
    expect(
      toMarketplaceConnectionDTO(
        connection({ lastRevocationSyncAt: null, createdAt: NOW }),
        { now: NOW }
      ).revocationStale
    ).toBe(false);
    expect(
      toMarketplaceConnectionDTO(
        connection({
          lastRevocationSyncAt: null,
          createdAt: new Date(NOW.getTime() - 60 * 60_000),
        }),
        { now: NOW }
      ).revocationStale
    ).toBe(true);
  });

  test("an inactive connection is stale even after a recent sync", () => {
    expect(
      toMarketplaceConnectionDTO(
        connection({
          status: "reauth_required",
          lastRevocationSyncAt: new Date(NOW.getTime() - 60_000),
        }),
        { now: NOW }
      ).revocationStale
    ).toBe(true);
  });
});
