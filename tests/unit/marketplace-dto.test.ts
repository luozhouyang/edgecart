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

describe("marketplace connection DTO", () => {
  test("maps the active connection without revocation staleness", () => {
    const dto = toMarketplaceConnectionDTO(connection());
    expect(dto).toMatchObject({
      id: "mpconn_test",
      storeId: "str_test",
      marketplaceOrigin: "https://marketplace.test",
      status: "active",
      telemetryEnabled: false,
      syncIntervalMinutes: 15,
    });
    expect("revocationStale" in dto).toBe(false);
    expect("resetRequired" in dto).toBe(false);
  });
});
