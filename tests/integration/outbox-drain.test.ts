import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import {
  drainAllPendingOutbox,
  drainOutboxEventsForStore,
  listStoresWithPendingOutbox,
  OUTBOX_LEASE_MS,
  OUTBOX_MAX_ATTEMPTS,
  purgeOutboxEvents,
} from "../../packages/commerce/src/services/observability.ts";
import { resetDatabase, testDb } from "./helpers";

/**
 * Outbox delivery semantics run against a real D1 database (the official
 * Workers Vitest integration), so the CAS claims, lease arithmetic and purge
 * statements are exercised with D1's own SQL engine rather than a stand-in.
 */

beforeEach(async () => {
  await resetDatabase();
});

async function seedStores(storeIds: readonly string[]): Promise<void> {
  if (storeIds.length === 0) {
    return;
  }
  // Each event seeds its store, so this has to tolerate a store that already
  // exists from a previous insertion in the same test.
  await env.DB.batch(
    storeIds.map((id) =>
      env.DB.prepare(
        "insert or ignore into store (id, name, handle) values (?, ?, ?)"
      ).bind(id, id, id)
    )
  );
}

interface InsertEventOptions {
  storeId?: string;
  eventType?: string;
  status?: string;
  attempts?: number;
  availableAt?: number;
  createdAt?: number;
}

async function insertEvent(
  id: string,
  options: InsertEventOptions = {}
): Promise<void> {
  const createdAt = options.createdAt ?? Date.now() - 1_000;
  const storeId = options.storeId ?? "store_1";
  await seedStores([storeId]);
  await env.DB.prepare(
    `insert into outbox_event
       (id, store_id, event_type, aggregate_type, aggregate_id, payload,
        status, attempts, available_at, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      storeId,
      options.eventType ?? "order.placed",
      "order",
      `order_${id}`,
      "{}",
      options.status ?? "pending",
      options.attempts ?? 0,
      options.availableAt ?? Date.now() - 1_000,
      createdAt,
      createdAt
    )
    .run();
}

async function readEvent(id: string): Promise<{
  status: string;
  attempts: number;
  available_at: number;
  processed_at: number | null;
  error: string | null;
}> {
  const row = await env.DB.prepare(
    `select status, attempts, available_at, processed_at, error
     from outbox_event where id = ?`
  )
    .bind(id)
    .first<{
      status: string;
      attempts: number;
      available_at: number;
      processed_at: number | null;
      error: string | null;
    }>();
  if (!row) {
    throw new Error(`outbox event not found: ${id}`);
  }
  return row;
}

test("concurrent outbox drains deliver each row exactly once", async () => {
  const db = testDb();
  await insertEvent("obx_once");

  let deliveries = 0;
  const deliver = async (): Promise<void> => {
    deliveries += 1;
    // Yield so both drains overlap between selection and claim.
    await new Promise((resolve) => setTimeout(resolve, 10));
  };

  const [first, second] = await Promise.all([
    drainOutboxEventsForStore(db, "store_1", 20, { deliver }),
    drainOutboxEventsForStore(db, "store_1", 20, { deliver }),
  ]);

  expect(deliveries).toBe(1);
  expect(first.drained + second.drained).toBe(1);
  expect(first.events.length + second.events.length).toBe(1);

  const row = await readEvent("obx_once");
  expect(row.status).toBe("processed");
  expect(row.attempts).toBe(1);
  expect(row.processed_at).not.toBeNull();
});

test("failed delivery backs off, then marks the event failed", async () => {
  const db = testDb();
  await insertEvent("obx_retry");
  await insertEvent("obx_exhausted", {
    attempts: OUTBOX_MAX_ATTEMPTS - 1,
  });

  const deliver = async (): Promise<void> => {
    throw new Error("publisher unavailable");
  };

  const result = await drainOutboxEventsForStore(db, "store_1", 20, {
    deliver,
  });
  expect(result.drained).toBe(0);
  expect(result.events).toEqual([]);

  const retry = await readEvent("obx_retry");
  expect(retry.status).toBe("pending");
  expect(retry.attempts).toBe(1);
  expect(retry.error).toMatch(/publisher unavailable/);
  expect(retry.available_at).toBeGreaterThan(Date.now());

  const exhausted = await readEvent("obx_exhausted");
  expect(exhausted.status).toBe("failed");
  expect(exhausted.attempts).toBe(OUTBOX_MAX_ATTEMPTS);
  expect(exhausted.processed_at).toBeNull();
});

test("processed outbox rows are not selected again", async () => {
  const db = testDb();
  await insertEvent("obx_done");

  let deliveries = 0;
  const deliver = async (): Promise<void> => {
    deliveries += 1;
  };

  const first = await drainOutboxEventsForStore(db, "store_1", 20, {
    deliver,
  });
  const second = await drainOutboxEventsForStore(db, "store_1", 20, {
    deliver,
  });

  expect(first.drained).toBe(1);
  expect(second.drained).toBe(0);
  expect(deliveries).toBe(1);
});

test("listStoresWithPendingOutbox returns distinct available stores by store id", async () => {
  const db = testDb();
  // Two events for store_1, inserted out of chronological order.
  await insertEvent("obx_s1_new", { storeId: "store_1", createdAt: 1_500 });
  await insertEvent("obx_s1_old", { storeId: "store_1", createdAt: 1_000 });
  await insertEvent("obx_s2", { storeId: "store_2", createdAt: 2_000 });
  // Future events are not deliverable yet.
  await insertEvent("obx_s3_future", {
    storeId: "store_3",
    createdAt: 500,
    availableAt: Date.now() + 60_000,
  });
  // Processed and failed rows are ignored.
  await insertEvent("obx_s4_done", {
    storeId: "store_4",
    createdAt: 100,
    status: "processed",
  });
  await insertEvent("obx_s5_failed", {
    storeId: "store_5",
    createdAt: 100,
    status: "failed",
  });

  expect(await listStoresWithPendingOutbox(db)).toEqual(["store_1", "store_2"]);
  expect(await listStoresWithPendingOutbox(db, 1)).toEqual(["store_1"]);
});

test("drainAllPendingOutbox drains multiple stores within per-store limits", async () => {
  const db = testDb();
  for (let index = 0; index < 3; index += 1) {
    await insertEvent(`obx_s1_${index}`, {
      storeId: "store_1",
      createdAt: 1_000 + index,
    });
  }
  for (let index = 0; index < 2; index += 1) {
    await insertEvent(`obx_s2_${index}`, {
      storeId: "store_2",
      createdAt: 1_000 + index,
    });
  }

  const delivered: string[] = [];
  const result = await drainAllPendingOutbox(db, {
    perStoreLimit: 2,
    deliver: async (event): Promise<void> => {
      delivered.push(event.id);
    },
  });

  expect(result.stores).toBe(2);
  expect(result.drained).toBe(4);
  expect(result.events.length).toBe(4);
  expect(result.failures).toEqual([]);
  expect(result.errorCount).toBe(0);
  expect(delivered.length).toBe(4);

  const processed = await env.DB.prepare(
    `select store_id, count(*) as count from outbox_event
     where status = 'processed' group by store_id order by store_id`
  ).all<{ store_id: string; count: number }>();
  expect(processed.results).toEqual([
    { store_id: "store_1", count: 2 },
    { store_id: "store_2", count: 2 },
  ]);

  // One store_1 event remains pending for the next sweep.
  const pending = await env.DB.prepare(
    `select store_id, count(*) as count from outbox_event
     where status = 'pending' group by store_id`
  ).all<{ store_id: string; count: number }>();
  expect(pending.results).toEqual([{ store_id: "store_1", count: 1 }]);
});

test("drainAllPendingOutbox isolates one store's delivery failure", async () => {
  const db = testDb();
  await insertEvent("obx_ok", { storeId: "store_1", createdAt: 1_000 });
  await insertEvent("obx_bad", { storeId: "store_2", createdAt: 2_000 });

  const result = await drainAllPendingOutbox(db, {
    deliver: async (event): Promise<void> => {
      if (event.store_id === "store_2") {
        throw new Error("downstream unavailable");
      }
    },
  });

  expect(result.drained).toBe(1);
  expect(result.events[0].id).toBe("obx_ok");
  expect(result.errorCount).toBe(1);
  expect(result.failures.length).toBe(1);
  expect(result.failures[0].store_id).toBe("store_2");
  expect(result.failures[0].event_id).toBe("obx_bad");
  expect(result.failures[0].error).toMatch(/downstream unavailable/);

  const ok = await readEvent("obx_ok");
  expect(ok.status).toBe("processed");
  expect(ok.attempts).toBe(1);

  // The failing store keeps its event with a backoff instead of aborting.
  const bad = await readEvent("obx_bad");
  expect(bad.status).toBe("pending");
  expect(bad.attempts).toBe(1);
  expect(bad.available_at).toBeGreaterThan(Date.now());
  expect(bad.error).toMatch(/downstream unavailable/);
});

test("concurrent drainAllPendingOutbox sweeps never double-deliver", async () => {
  const db = testDb();
  for (let index = 0; index < 4; index += 1) {
    await insertEvent(`obx_c1_${index}`, {
      storeId: "store_1",
      createdAt: 1_000 + index,
    });
  }
  for (let index = 0; index < 3; index += 1) {
    await insertEvent(`obx_c2_${index}`, {
      storeId: "store_2",
      createdAt: 1_000 + index,
    });
  }

  const delivered: string[] = [];
  const deliver = async (event: { id: string }): Promise<void> => {
    delivered.push(event.id);
    // Yield so the sweeps overlap between selection and claim.
    await new Promise((resolve) => setTimeout(resolve, 5));
  };

  const [first, second] = await Promise.all([
    drainAllPendingOutbox(db, { deliver }),
    drainAllPendingOutbox(db, { deliver }),
  ]);

  expect(delivered.length).toBe(7);
  expect(new Set(delivered).size).toBe(7);
  expect(first.drained + second.drained).toBe(7);
  expect(first.errorCount + second.errorCount).toBe(0);

  const rows = await env.DB.prepare(
    "select status, attempts from outbox_event order by id"
  ).all<{ status: string; attempts: number }>();
  expect(rows.results.length).toBe(7);
  for (const row of rows.results) {
    expect(row.status).toBe("processed");
    expect(row.attempts).toBe(1);
  }
});

test("drainAllPendingOutbox rotates the store slice every minute", async () => {
  const storeIds = [
    "store_1",
    "store_2",
    "store_3",
    "store_4",
    "store_5",
  ];

  const selectedAt = async (nowMs: number): Promise<string[]> => {
    await resetDatabase();
    for (const [index, storeId] of storeIds.entries()) {
      await insertEvent(`obx_${storeId}`, {
        storeId,
        createdAt: index + 1,
        availableAt: 0,
      });
    }

    const drainedStoreIds: string[] = [];
    const result = await drainAllPendingOutbox(testDb(), {
      storeLimit: 2,
      perStoreLimit: 1,
      nowMs,
      deliver: async (event): Promise<void> => {
        drainedStoreIds.push(event.store_id);
      },
    });

    expect(result.stores).toBe(2);
    expect(result.failures).toEqual([]);
    return drainedStoreIds;
  };

  // offset = floor(nowMs / 60_000) % 5
  expect(await selectedAt(0)).toEqual(["store_1", "store_2"]);
  expect(await selectedAt(60_000)).toEqual(["store_2", "store_3"]);
  expect(await selectedAt(240_000)).toEqual(["store_5", "store_1"]);
});

test("outbox lease is safely longer than the one-minute cron interval", () => {
  expect(OUTBOX_LEASE_MS).toBeGreaterThan(60_000);
  expect(OUTBOX_LEASE_MS).toBe(5 * 60_000);
});

describe("purgeOutboxEvents", () => {
  test("deletes only old processed/failed rows", async () => {
    const db = testDb();
    const nowMs = Date.UTC(2026, 0, 1);
    const dayMs = 24 * 60 * 60 * 1000;
    const old = nowMs - 45 * dayMs;
    const recent = nowMs - 5 * dayMs;

    await insertEvent("obx_old_processed", {
      status: "processed",
      createdAt: old,
    });
    await insertEvent("obx_old_failed", {
      status: "failed",
      createdAt: old,
    });
    // Pending rows are never purged, no matter how old.
    await insertEvent("obx_old_pending", { createdAt: old });
    await insertEvent("obx_recent_processed", {
      status: "processed",
      createdAt: recent,
    });
    await insertEvent("obx_new_processed", {
      status: "processed",
      createdAt: nowMs,
    });

    const result = await purgeOutboxEvents(db, {
      olderThanDays: 30,
      limit: 100,
      nowMs,
    });

    expect(result).toEqual({ deleted: 2, batches: 1 });

    const remaining = await env.DB.prepare(
      "select id from outbox_event order by id"
    ).all<{ id: string }>();
    expect(remaining.results).toEqual([
      { id: "obx_new_processed" },
      { id: "obx_old_pending" },
      { id: "obx_recent_processed" },
    ]);
  });

  test("deletes in bounded batches per call", async () => {
    const db = testDb();
    const nowMs = Date.UTC(2026, 0, 1);
    const old = nowMs - 60 * 24 * 60 * 60 * 1000;

    for (let index = 0; index < 5; index += 1) {
      await insertEvent(`obx_old_${index}`, {
        status: index % 2 === 0 ? "processed" : "failed",
        createdAt: old + index,
      });
    }

    const first = await purgeOutboxEvents(db, {
      olderThanDays: 30,
      limit: 2,
      nowMs,
    });
    expect(first).toEqual({ deleted: 2, batches: 1 });

    const second = await purgeOutboxEvents(db, {
      olderThanDays: 30,
      limit: 10,
      nowMs,
    });
    expect(second).toEqual({ deleted: 3, batches: 1 });

    const third = await purgeOutboxEvents(db, {
      olderThanDays: 30,
      limit: 10,
      nowMs,
    });
    expect(third).toEqual({ deleted: 0, batches: 0 });
  });
});
