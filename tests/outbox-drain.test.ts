import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import type { CommerceDatabase } from "../packages/commerce/src/db.ts";
import {
  drainAllPendingOutbox,
  drainOutboxEventsForStore,
  listStoresWithPendingOutbox,
  OUTBOX_LEASE_MS,
  OUTBOX_MAX_ATTEMPTS,
  purgeOutboxEvents,
} from "../packages/commerce/src/services/observability.ts";

// `apps/edgecart` owns the SQLite dev dependencies; resolving them from there
// also mirrors the Worker's D1 shape (`meta.changes` is emulated below).
const require = createRequire(
  new URL("../apps/edgecart/package.json", import.meta.url)
);
const { drizzle } = require("drizzle-orm/better-sqlite3");
const Database = require("better-sqlite3");

function createDatabase(): {
  db: CommerceDatabase;
  sqlite: InstanceType<typeof Database>;
} {
  const sqlite = new Database(":memory:");
  sqlite.exec(`
    create table outbox_event (
      id text primary key not null,
      store_id text not null,
      event_type text not null,
      aggregate_type text not null,
      aggregate_id text not null,
      payload text not null,
      status text default 'pending' not null,
      attempts integer default 0 not null,
      available_at integer default (unixepoch() * 1000) not null,
      processed_at integer,
      error text,
      metadata text,
      created_at integer default (unixepoch() * 1000) not null,
      updated_at integer default (unixepoch() * 1000) not null
    );
  `);

  return {
    // The D1 generic is intentionally erased for the in-memory driver.
    db: drizzle(sqlite) as unknown as CommerceDatabase,
    sqlite,
  };
}

function insertEvent(
  sqlite: InstanceType<typeof Database>,
  id: string,
  options: {
    storeId?: string;
    eventType?: string;
    status?: string;
    attempts?: number;
    availableAt?: number;
    createdAt?: number;
  } = {}
): void {
  const createdAt = options.createdAt ?? Date.now() - 1000;
  sqlite
    .prepare(
      `insert into outbox_event
         (id, store_id, event_type, aggregate_type, aggregate_id, payload,
          status, attempts, available_at, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      options.storeId ?? "store_1",
      options.eventType ?? "order.placed",
      "order",
      `order_${id}`,
      "{}",
      options.status ?? "pending",
      options.attempts ?? 0,
      options.availableAt ?? Date.now() - 1000,
      createdAt,
      createdAt
    );
}

function readEvent(
  sqlite: InstanceType<typeof Database>,
  id: string
): {
  status: string;
  attempts: number;
  available_at: number;
  processed_at: number | null;
  error: string | null;
} {
  return sqlite
    .prepare(
      `select status, attempts, available_at, processed_at, error
       from outbox_event where id = ?`
    )
    .get(id);
}

test("concurrent outbox drains deliver each row exactly once", async () => {
  const { db, sqlite } = createDatabase();
  insertEvent(sqlite, "obx_once");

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

  assert.equal(deliveries, 1);
  assert.equal(first.drained + second.drained, 1);
  assert.equal(first.events.length + second.events.length, 1);

  const row = readEvent(sqlite, "obx_once");
  assert.equal(row.status, "processed");
  assert.equal(row.attempts, 1);
  assert.notEqual(row.processed_at, null);
});

test("failed delivery backs off, then marks the event failed", async () => {
  const { db, sqlite } = createDatabase();
  insertEvent(sqlite, "obx_retry");
  insertEvent(sqlite, "obx_exhausted", {
    attempts: OUTBOX_MAX_ATTEMPTS - 1,
  });

  const deliver = async (): Promise<void> => {
    throw new Error("publisher unavailable");
  };

  const result = await drainOutboxEventsForStore(db, "store_1", 20, {
    deliver,
  });
  assert.equal(result.drained, 0);
  assert.deepEqual(result.events, []);

  const retry = readEvent(sqlite, "obx_retry");
  assert.equal(retry.status, "pending");
  assert.equal(retry.attempts, 1);
  assert.match(retry.error ?? "", /publisher unavailable/);
  assert.ok(retry.available_at > Date.now());

  const exhausted = readEvent(sqlite, "obx_exhausted");
  assert.equal(exhausted.status, "failed");
  assert.equal(exhausted.attempts, OUTBOX_MAX_ATTEMPTS);
  assert.equal(exhausted.processed_at, null);
});

test("processed outbox rows are not selected again", async () => {
  const { db, sqlite } = createDatabase();
  insertEvent(sqlite, "obx_done");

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

  assert.equal(first.drained, 1);
  assert.equal(second.drained, 0);
  assert.equal(deliveries, 1);
});

test("listStoresWithPendingOutbox returns distinct available stores by store id", async () => {
  const { db, sqlite } = createDatabase();
  // Two events for store_1, inserted out of chronological order.
  insertEvent(sqlite, "obx_s1_new", {
    storeId: "store_1",
    createdAt: 1_500,
  });
  insertEvent(sqlite, "obx_s1_old", {
    storeId: "store_1",
    createdAt: 1_000,
  });
  insertEvent(sqlite, "obx_s2", {
    storeId: "store_2",
    createdAt: 2_000,
  });
  // Future events are not deliverable yet.
  insertEvent(sqlite, "obx_s3_future", {
    storeId: "store_3",
    createdAt: 500,
    availableAt: Date.now() + 60_000,
  });
  // Processed and failed rows are ignored.
  insertEvent(sqlite, "obx_s4_done", {
    storeId: "store_4",
    createdAt: 100,
    status: "processed",
  });
  insertEvent(sqlite, "obx_s5_failed", {
    storeId: "store_5",
    createdAt: 100,
    status: "failed",
  });

  assert.deepEqual(await listStoresWithPendingOutbox(db), [
    "store_1",
    "store_2",
  ]);
  assert.deepEqual(await listStoresWithPendingOutbox(db, 1), ["store_1"]);
});

test("drainAllPendingOutbox drains multiple stores within per-store limits", async () => {
  const { db, sqlite } = createDatabase();
  for (let index = 0; index < 3; index += 1) {
    insertEvent(sqlite, `obx_s1_${index}`, {
      storeId: "store_1",
      createdAt: 1_000 + index,
    });
  }
  for (let index = 0; index < 2; index += 1) {
    insertEvent(sqlite, `obx_s2_${index}`, {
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

  assert.equal(result.stores, 2);
  assert.equal(result.drained, 4);
  assert.equal(result.events.length, 4);
  assert.deepEqual(result.failures, []);
  assert.equal(result.errorCount, 0);
  assert.equal(delivered.length, 4);

  const processed = sqlite
    .prepare(
      `select store_id, count(*) as count from outbox_event
       where status = 'processed' group by store_id order by store_id`
    )
    .all();
  assert.deepEqual(processed, [
    { store_id: "store_1", count: 2 },
    { store_id: "store_2", count: 2 },
  ]);

  // One store_1 event remains pending for the next sweep.
  const pending = sqlite
    .prepare(
      `select store_id, count(*) as count from outbox_event
       where status = 'pending' group by store_id`
    )
    .all();
  assert.deepEqual(pending, [{ store_id: "store_1", count: 1 }]);
});

test("drainAllPendingOutbox isolates one store's delivery failure", async () => {
  const { db, sqlite } = createDatabase();
  insertEvent(sqlite, "obx_ok", { storeId: "store_1", createdAt: 1_000 });
  insertEvent(sqlite, "obx_bad", { storeId: "store_2", createdAt: 2_000 });

  const result = await drainAllPendingOutbox(db, {
    deliver: async (event): Promise<void> => {
      if (event.store_id === "store_2") {
        throw new Error("downstream unavailable");
      }
    },
  });

  assert.equal(result.drained, 1);
  assert.equal(result.events[0].id, "obx_ok");
  assert.equal(result.errorCount, 1);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].store_id, "store_2");
  assert.equal(result.failures[0].event_id, "obx_bad");
  assert.match(result.failures[0].error, /downstream unavailable/);

  const ok = readEvent(sqlite, "obx_ok");
  assert.equal(ok.status, "processed");
  assert.equal(ok.attempts, 1);

  // The failing store keeps its event with a backoff instead of aborting.
  const bad = readEvent(sqlite, "obx_bad");
  assert.equal(bad.status, "pending");
  assert.equal(bad.attempts, 1);
  assert.ok(bad.available_at > Date.now());
  assert.match(bad.error ?? "", /downstream unavailable/);
});

test("concurrent drainAllPendingOutbox sweeps never double-deliver", async () => {
  const { db, sqlite } = createDatabase();
  for (let index = 0; index < 4; index += 1) {
    insertEvent(sqlite, `obx_c1_${index}`, {
      storeId: "store_1",
      createdAt: 1_000 + index,
    });
  }
  for (let index = 0; index < 3; index += 1) {
    insertEvent(sqlite, `obx_c2_${index}`, {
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

  assert.equal(delivered.length, 7);
  assert.equal(new Set(delivered).size, 7);
  assert.equal(first.drained + second.drained, 7);
  assert.equal(first.errorCount + second.errorCount, 0);

  const rows = sqlite
    .prepare(
      `select status, attempts from outbox_event order by id`
    )
    .all() as Array<{ status: string; attempts: number }>;
  assert.equal(rows.length, 7);
  for (const row of rows) {
    assert.equal(row.status, "processed");
    assert.equal(row.attempts, 1);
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
    const { db, sqlite } = createDatabase();
    for (const [index, storeId] of storeIds.entries()) {
      insertEvent(sqlite, `obx_${storeId}`, {
        storeId,
        createdAt: index + 1,
        availableAt: 0,
      });
    }

    const drainedStoreIds: string[] = [];
    const result = await drainAllPendingOutbox(db, {
      storeLimit: 2,
      perStoreLimit: 1,
      nowMs,
      deliver: async (event): Promise<void> => {
        drainedStoreIds.push(event.store_id);
      },
    });

    assert.equal(result.stores, 2);
    assert.deepEqual(result.failures, []);
    return drainedStoreIds;
  };

  // offset = floor(nowMs / 60_000) % 5
  assert.deepEqual(await selectedAt(0), ["store_1", "store_2"]);
  assert.deepEqual(await selectedAt(60_000), ["store_2", "store_3"]);
  assert.deepEqual(await selectedAt(240_000), ["store_5", "store_1"]);
});

test("outbox lease is safely longer than the one-minute cron interval", () => {
  assert.ok(OUTBOX_LEASE_MS > 60_000);
  assert.equal(OUTBOX_LEASE_MS, 5 * 60_000);
});

test("purgeOutboxEvents deletes only old processed/failed rows", async () => {
  const { db, sqlite } = createDatabase();
  const nowMs = Date.UTC(2026, 0, 1);
  const dayMs = 24 * 60 * 60 * 1000;
  const old = nowMs - 45 * dayMs;
  const recent = nowMs - 5 * dayMs;

  insertEvent(sqlite, "obx_old_processed", {
    status: "processed",
    createdAt: old,
  });
  insertEvent(sqlite, "obx_old_failed", {
    status: "failed",
    createdAt: old,
  });
  // Pending rows are never purged, no matter how old.
  insertEvent(sqlite, "obx_old_pending", { createdAt: old });
  insertEvent(sqlite, "obx_recent_processed", {
    status: "processed",
    createdAt: recent,
  });
  insertEvent(sqlite, "obx_new_processed", {
    status: "processed",
    createdAt: nowMs,
  });

  const result = await purgeOutboxEvents(db, {
    olderThanDays: 30,
    limit: 100,
    nowMs,
  });

  assert.deepEqual(result, { deleted: 2, batches: 1 });

  const remaining = sqlite
    .prepare(`select id from outbox_event order by id`)
    .all() as Array<{ id: string }>;
  assert.deepEqual(remaining, [
    { id: "obx_new_processed" },
    { id: "obx_old_pending" },
    { id: "obx_recent_processed" },
  ]);
});

test("purgeOutboxEvents deletes in bounded batches per call", async () => {
  const { db, sqlite } = createDatabase();
  const nowMs = Date.UTC(2026, 0, 1);
  const old = nowMs - 60 * 24 * 60 * 60 * 1000;

  for (let index = 0; index < 5; index += 1) {
    insertEvent(sqlite, `obx_old_${index}`, {
      status: index % 2 === 0 ? "processed" : "failed",
      createdAt: old + index,
    });
  }

  const first = await purgeOutboxEvents(db, {
    olderThanDays: 30,
    limit: 2,
    nowMs,
  });
  assert.deepEqual(first, { deleted: 2, batches: 1 });

  const second = await purgeOutboxEvents(db, {
    olderThanDays: 30,
    limit: 10,
    nowMs,
  });
  assert.deepEqual(second, { deleted: 3, batches: 1 });

  const third = await purgeOutboxEvents(db, {
    olderThanDays: 30,
    limit: 10,
    nowMs,
  });
  assert.deepEqual(third, { deleted: 0, batches: 0 });
});
