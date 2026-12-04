import { beforeEach, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";

import { pluginDelivery, type CommerceDatabase } from "../../packages/commerce-core/src/index.ts";
import type { OutboxEventDTO, PluginEventData } from "@edgecart/contract";
import {
  computePluginTrustHash,
  parsePluginManifest,
  type PluginManifest,
} from "../../packages/plugin-sdk/src/index.ts";
import {
  deliverPendingPluginDeliveries,
  fanOutPluginDeliveriesForEvent,
  installPluginRelease,
  publishPluginRelease,
  purgePluginDeliveries,
  setPluginInstallationEnabled,
} from "../../packages/plugin-runtime/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function manifest(
  overrides: Partial<PluginManifest> = {}
): PluginManifest {
  return parsePluginManifest({
    schemaVersion: 1,
    id: "acme.ordersync",
    name: "Acme Order Sync",
    version: "1.0.0",
    runtime: "sandboxed",
    capabilities: ["orders:read"],
    hooks: ["order:created"],
    ...overrides,
  });
}

async function publishAndInstall(
  db: CommerceDatabase,
  storeId: string,
  pluginManifest: PluginManifest
) {
  const bundle = "export default { fetch() { return new Response('ok'); } };";
  const release = await publishPluginRelease({
    db,
    manifest: pluginManifest,
    bundleKey: `bundles/${pluginManifest.id}/${pluginManifest.version}.js`,
    bundleHash: await sha256Hex(bundle),
  });
  const installation = await installPluginRelease({
    db,
    storeId,
    releaseId: release.id,
    grantedCapabilities: pluginManifest.capabilities,
    trustHash: await computePluginTrustHash(pluginManifest),
  });
  return { release, installation };
}

function event(storeId: string, overrides: Partial<OutboxEventDTO> = {}) {
  const now = new Date().toISOString();
  return {
    id: "evt_order_1",
    store_id: storeId,
    event_type: "order.created",
    aggregate_type: "order",
    aggregate_id: "ord_1",
    payload: { order_id: "ord_1", total: 4_000, currency_code: "usd" },
    status: "pending",
    attempts: 0,
    available_at: now,
    processed_at: null,
    error: null,
    metadata: {},
    created_at: now,
    updated_at: now,
    ...overrides,
  } satisfies OutboxEventDTO;
}

let db: CommerceDatabase;
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
});

describe("plugin action delivery", () => {
  test("fans out one row per active installation and is idempotent", async () => {
    const pluginManifest = manifest();
    const { installation } = await publishAndInstall(
      db,
      storeId,
      pluginManifest
    );

    const first = await fanOutPluginDeliveriesForEvent(
      db,
      event(storeId)
    );
    expect(first).toBe(1);

    const rows = await db
      .select()
      .from(pluginDelivery)
      .where(eq(pluginDelivery.installationId, installation.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      eventId: "evt_order_1",
      eventType: "order.created",
      status: "pending",
      attempts: 0,
    });

    // A queue redelivery or overlapping cron tick must not duplicate work.
    expect(
      await fanOutPluginDeliveriesForEvent(db, event(storeId))
    ).toBe(0);
  });

  test("delivers due rows once and records the outcome", async () => {
    const { installation } = await publishAndInstall(
      db,
      storeId,
      manifest()
    );
    await fanOutPluginDeliveriesForEvent(db, event(storeId));

    const seen: PluginEventData[] = [];
    const result = await deliverPendingPluginDeliveries(db, {
      invoke: async (invocation) => {
        expect(invocation.installId).toBe(installation.id);
        expect(invocation.hook).toBe("order:created");
        seen.push(invocation.payload);
        return { ok: true };
      },
    });

    const [row] = await db
      .select()
      .from(pluginDelivery)
      .where(eq(pluginDelivery.installationId, installation.id));
    expect(result).toMatchObject({
      attempted: 1,
      delivered: 1,
      failed: 0,
      skipped: 0,
    });
    expect(seen).toEqual([
      { order_id: "ord_1", total: 4_000, currency_code: "usd" },
    ]);

    expect(row.status).toBe("delivered");
    expect(row.attempts).toBe(1);
    expect(row.deliveredAt).not.toBeNull();
    expect(row.error).toBeNull();
  });

  test("retries with backoff and skips removed installations", async () => {
    const pluginManifest = manifest();
    const { installation } = await publishAndInstall(
      db,
      storeId,
      pluginManifest
    );
    await fanOutPluginDeliveriesForEvent(db, event(storeId));

    const failed = await deliverPendingPluginDeliveries(db, {
      invoke: async () => ({ ok: false, error: "upstream unavailable" }),
    });
    expect(failed).toMatchObject({ attempted: 1, delivered: 0, failed: 1 });

    const [afterFailure] = await db
      .select()
      .from(pluginDelivery)
      .where(eq(pluginDelivery.installationId, installation.id));
    expect(afterFailure.status).toBe("pending");
    expect(afterFailure.attempts).toBe(1);
    expect(afterFailure.error).toBe("upstream unavailable");
    expect(afterFailure.nextAttemptAt.getTime()).toBeGreaterThan(
      Date.now() + 20_000
    );

    // Not due yet: a second sweep in the same window must not retry.
    expect(
      (
        await deliverPendingPluginDeliveries(db, {
          invoke: async () => ({ ok: true }),
        })
      ).attempted
    ).toBe(0);

    await setPluginInstallationEnabled(
      db,
      storeId,
      installation.id,
      false
    );
    const skipped = await deliverPendingPluginDeliveries(db, {
      now: new Date(startOfTomorrow(afterFailure.nextAttemptAt)),
      invoke: async () => ({
        ok: false,
        permanent: true,
        error: "Plugin installation is not active",
      }),
    });
    expect(skipped).toMatchObject({ attempted: 1, skipped: 1 });

    const [afterSkip] = await db
      .select()
      .from(pluginDelivery)
      .where(eq(pluginDelivery.installationId, installation.id));
    expect(afterSkip.status).toBe("skipped");
    expect(afterSkip.attempts).toBe(2);
  });

  test("only fans out to plugins subscribed to the matching action hook", async () => {
    await publishAndInstall(db, storeId, manifest());
    await publishAndInstall(
      db,
      storeId,
      manifest({
        id: "acme.paymentsync",
        name: "Acme Payment Sync",
        capabilities: ["payments:read"],
        hooks: ["refund:created"],
      })
    );

    expect(
      await fanOutPluginDeliveriesForEvent(
        db,
        event(storeId, { id: "evt_2", event_type: "payment.captured" })
      )
    ).toBe(0);
    expect(
      await fanOutPluginDeliveriesForEvent(
        db,
        event(storeId, { id: "evt_3", event_type: "order.created" })
      )
    ).toBe(1);
  });

  test("purges only settled rows older than the retention window", async () => {
    const { installation } = await publishAndInstall(
      db,
      storeId,
      manifest()
    );
    await fanOutPluginDeliveriesForEvent(db, event(storeId));
    await deliverPendingPluginDeliveries(db, {
      invoke: async () => ({ ok: true }),
    });

    const inside = await purgePluginDeliveries(db, {
      olderThanDays: 30,
      nowMs: Date.now(),
    });
    expect(inside.deleted).toBe(0);

    const outside = await purgePluginDeliveries(db, {
      olderThanDays: 30,
      nowMs: Date.now() + 31 * 24 * 60 * 60 * 1000,
    });
    expect(outside.deleted).toBe(1);

    const remaining = await db
      .select()
      .from(pluginDelivery)
      .where(
        and(
          eq(pluginDelivery.installationId, installation.id),
          eq(pluginDelivery.status, "delivered")
        )
      );
    expect(remaining).toHaveLength(0);
  });
});

function startOfTomorrow(date: Date): number {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime();
}
