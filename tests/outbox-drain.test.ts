import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import type { CommerceDatabase } from "../packages/commerce/src/db.ts";
import {
  drainOutboxEventsForStore,
  OUTBOX_MAX_ATTEMPTS,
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
  options: { attempts?: number; availableAt?: number } = {}
): void {
  sqlite
    .prepare(
      `insert into outbox_event
         (id, store_id, event_type, aggregate_type, aggregate_id, payload,
          attempts, available_at)
       values (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      "store_1",
      "order.placed",
      "order",
      `order_${id}`,
      "{}",
      options.attempts ?? 0,
      options.availableAt ?? Date.now() - 1000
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
