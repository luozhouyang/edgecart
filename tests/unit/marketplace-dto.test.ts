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
    nextSyncAt: new Date(NOW.getTime() + 10 * 60_000),
    lastError: null,
    connectedBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("marketplace connection staleness", () => {
  test("a recently synced active connection is not stale", () => {
    expect(
      toMarketplaceConnectionDTO(connection(), { now: NOW }).revocationStale
    ).toBe(false);
  });

  test("an active connection older than three sync intervals is stale", () => {
    const stale = connection({
      lastSyncAt: new Date(NOW.getTime() - 46 * 60_000),
    });
    expect(
      toMarketplaceConnectionDTO(stale, { now: NOW }).revocationStale
    ).toBe(true);
  });

  test("a never-synced or inactive connection is stale", () => {
    expect(
      toMarketplaceConnectionDTO(connection({ lastSyncAt: null }), {
        now: NOW,
      }).revocationStale
    ).toBe(true);
    expect(
      toMarketplaceConnectionDTO(
        connection({
          status: "reauth_required",
          lastSyncAt: new Date(NOW.getTime() - 60_000),
        }),
        { now: NOW }
      ).revocationStale
    ).toBe(true);
  });
});
