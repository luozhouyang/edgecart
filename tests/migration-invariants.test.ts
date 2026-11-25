import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import {
  MAX_IN_ARRAY_SIZE,
  chunk,
  inChunks,
} from "../packages/commerce/src/common/chunks.ts";

/**
 * Applies the real trigger statements from the Drizzle migrations to a
 * minimal in-memory schema and asserts that each commerce invariant aborts
 * the offending write.
 */

const MIGRATIONS = [
  "apps/edgecart/drizzle/migrations/0014_pale_husk.sql",
  "apps/edgecart/drizzle/migrations/0015_review_invariants.sql",
  "apps/edgecart/drizzle/migrations/0015_black_junta.sql",
  "apps/edgecart/drizzle/migrations/0016_wooden_franklin_storm.sql",
  "apps/edgecart/drizzle/migrations/0018_breezy_ender_wiggin.sql",
  "apps/edgecart/drizzle/migrations/0019_refund_status.sql",
  "apps/edgecart/drizzle/migrations/0021_graceful_proemial_gods.sql",
];

const BASE_SCHEMA = `
  create table payment_collection (
    id text primary key,
    order_id text,
    cart_id text,
    amount integer not null default 0,
    authorized_amount integer not null default 0,
    captured_amount integer not null default 0,
    refunded_amount integer not null default 0
  );
  create table payment (
    id text primary key,
    payment_collection_id text not null,
    amount integer not null,
    canceled_at integer
  );
  create table capture (
    id text primary key,
    payment_id text not null,
    amount integer not null,
    reference text,
    idempotency_key text
  );
  create table refund (
    id text primary key,
    payment_id text not null,
    amount integer not null,
    reference text,
    idempotency_key text,
    status text not null default 'succeeded',
    error text
  );
  create table order_item (
    id text primary key,
    quantity integer not null default 0,
    fulfilled_quantity integer not null default 0,
    shipped_quantity integer not null default 0,
    delivered_quantity integer not null default 0,
    return_requested_quantity integer not null default 0,
    return_received_quantity integer not null default 0
  );
  create table fulfillment (
    id text primary key,
    shipped_at integer,
    delivered_at integer,
    canceled_at integer
  );
  create table order_return (
    id text primary key,
    status text not null default 'requested',
    canceled_at integer
  );
  create table order_return_item (
    id text primary key,
    return_id text not null,
    quantity integer not null,
    received_quantity integer not null default 0,
    damaged_quantity integer not null default 0
  );
  create table order_claim_item (
    id text primary key,
    claim_id text not null,
    quantity integer not null,
    received_quantity integer not null default 0,
    damaged_quantity integer not null default 0
  );
  create table order_exchange_item (
    id text primary key,
    exchange_id text not null,
    quantity integer not null,
    received_quantity integer not null default 0,
    damaged_quantity integer not null default 0
  );
  create table promotion (
    id text primary key,
    "limit" integer,
    used integer not null default 0
  );
  create table campaign (
    id text primary key,
    budget_limit integer,
    budget_used integer not null default 0
  );
  create table "order" (
    id text primary key,
    cart_id text,
    status text not null default 'pending',
    version integer not null default 1
  );
`;

function createDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(BASE_SCHEMA);

  for (const path of MIGRATIONS) {
    const source = readFileSync(path, "utf8");
    for (const statement of source.split("--> statement-breakpoint")) {
      const sql = statement.trim();
      if (
        /create\s+trigger/i.test(sql) ||
        /^drop\s+trigger/i.test(sql) ||
        /^create unique index .*(refund|capture)/i.test(sql)
      ) {
        db.exec(sql);
      }
    }
  }

  return db;
}

test("chunk helpers keep each batch under the D1 parameter limit", async () => {
  assert.equal(MAX_IN_ARRAY_SIZE, 80);
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.throws(() => chunk([1], 0), RangeError);

  const parts: number[][] = [];
  const values = Array.from({ length: 170 }, (_, index) => index);
  const result = await inChunks(values, async (part) => {
    parts.push(part);
    return part.map((value) => value * 2);
  });

  assert.equal(parts.length, 3);
  assert.deepEqual(result, values.map((value) => value * 2));
});

test("payment amount guards reject over-authorization, capture, and refund", () => {
  const db = createDatabase();
  db.prepare(
    "insert into payment_collection (id, amount) values ('pc', 100)"
  ).run();
  db.prepare(
    "insert into payment (id, payment_collection_id, amount) values ('p1', 'pc', 60)"
  ).run();

  assert.throws(
    () =>
      db
        .prepare(
          "insert into payment (id, payment_collection_id, amount) values ('p2', 'pc', 50)"
        )
        .run(),
    /payment_amount_exceeded/
  );

  db.prepare(
    "insert into payment (id, payment_collection_id, amount) values ('p2', 'pc', 40)"
  ).run();
  db.prepare(
    "insert into capture (id, payment_id, amount) values ('c1', 'p1', 60)"
  ).run();

  assert.throws(
    () =>
      db
        .prepare(
          "insert into capture (id, payment_id, amount) values ('c2', 'p1', 1)"
        )
        .run(),
    /payment_amount_exceeded/
  );

  db.prepare(
    "insert into refund (id, payment_id, amount) values ('r1', 'p1', 40)"
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          "insert into refund (id, payment_id, amount) values ('r2', 'p1', 30)"
        )
        .run(),
    /payment_amount_exceeded/
  );

  // Failed refunds are audit rows and do not consume the captured amount.
  db.prepare(
    "insert into refund (id, payment_id, amount, status) values ('r3', 'p1', 60, 'failed')"
  ).run();
  db.prepare(
    "insert into refund (id, payment_id, amount) values ('r4', 'p1', 20)"
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          "insert into refund (id, payment_id, amount) values ('r5', 'p1', 1)"
        )
        .run(),
    /payment_amount_exceeded/
  );

  assert.throws(
    () =>
      db
        .prepare(
          "update payment_collection set captured_amount = 10 where id = 'pc'"
        )
        .run(),
    /payment_amount_exceeded/
  );
});

test("refund status flips respect the captured amount", () => {
  const db = createDatabase();
  db.prepare(
    "insert into payment_collection (id, amount) values ('pc', 100)"
  ).run();
  db.prepare(
    "insert into payment (id, payment_collection_id, amount) values ('p1', 'pc', 60)"
  ).run();
  db.prepare(
    "insert into capture (id, payment_id, amount) values ('c1', 'p1', 60)"
  ).run();

  // Two succeeded refunds consume the full captured amount.
  db.prepare(
    "insert into refund (id, payment_id, amount) values ('r1', 'p1', 40)"
  ).run();
  db.prepare(
    "insert into refund (id, payment_id, amount) values ('r2', 'p1', 20)"
  ).run();

  // Reversing one frees headroom; a new refund can take its place.
  db.prepare(
    "update refund set status = 'failed' where id = 'r1'"
  ).run();
  db.prepare(
    "insert into refund (id, payment_id, amount) values ('r3', 'p1', 40)"
  ).run();

  // A late success for the reversed refund would exceed the captured amount.
  assert.throws(
    () =>
      db
        .prepare("update refund set status = 'succeeded' where id = 'r1'")
        .run(),
    /payment_amount_exceeded/
  );

  // Updating a succeeded refund without changing its contribution is fine.
  db.prepare(
    "update refund set status = 'succeeded', error = 'note' where id = 'r3'"
  ).run();
});

test("refund idempotency keys are unique per payment", () => {
  const db = createDatabase();
  // The refund amount trigger requires captured money to refund against.
  db.prepare(
    "insert into payment_collection (id, amount) values ('pc1', 100)"
  ).run();
  db.prepare(
    "insert into payment_collection (id, amount) values ('pc2', 100)"
  ).run();
  db.prepare(
    "insert into payment (id, payment_collection_id, amount) values ('p1', 'pc1', 100)"
  ).run();
  db.prepare(
    "insert into payment (id, payment_collection_id, amount) values ('p2', 'pc2', 100)"
  ).run();
  db.prepare(
    "insert into capture (id, payment_id, amount) values ('c1', 'p1', 100)"
  ).run();
  db.prepare(
    "insert into capture (id, payment_id, amount) values ('c2', 'p2', 100)"
  ).run();
  db.prepare(
    "insert into refund (id, payment_id, amount, idempotency_key) values ('r1', 'p1', 10, 'key-1')"
  ).run();

  assert.throws(
    () =>
      db
        .prepare(
          "insert into refund (id, payment_id, amount, idempotency_key) values ('r2', 'p1', 10, 'key-1')"
        )
        .run(),
    /UNIQUE constraint failed/
  );

  db.prepare(
    "insert into refund (id, payment_id, amount, idempotency_key) values ('r3', 'p2', 10, 'key-1')"
  ).run();
  db.prepare(
    "insert into refund (id, payment_id, amount, idempotency_key) values ('r4', 'p1', 10, NULL)"
  ).run();
  db.prepare(
    "insert into refund (id, payment_id, amount, idempotency_key) values ('r5', 'p1', 10, NULL)"
  ).run();
});

test("capture idempotency keys are unique per payment", () => {
  const db = createDatabase();
  db.prepare(
    "insert into payment_collection (id, amount) values ('pc1', 100)"
  ).run();
  db.prepare(
    "insert into payment (id, payment_collection_id, amount) values ('p1', 'pc1', 100)"
  ).run();
  db.prepare(
    "insert into capture (id, payment_id, amount, idempotency_key) values ('c1', 'p1', 10, 'key-1')"
  ).run();

  assert.throws(
    () =>
      db
        .prepare(
          "insert into capture (id, payment_id, amount, idempotency_key) values ('c2', 'p1', 10, 'key-1')"
        )
        .run(),
    /UNIQUE constraint failed/
  );
  db.prepare(
    "insert into capture (id, payment_id, amount, idempotency_key) values ('c3', 'p1', 10, NULL)"
  ).run();
  db.prepare(
    "insert into capture (id, payment_id, amount, idempotency_key) values ('c4', 'p1', 10, NULL)"
  ).run();
});

test("order item quantity caps reject overflowing counters", () => {
  const db = createDatabase();
  db.prepare("insert into order_item (id, quantity) values ('i1', 3)").run();

  assert.throws(
    () =>
      db
        .prepare(
          "update order_item set fulfilled_quantity = 4 where id = 'i1'"
        )
        .run(),
    /quantity_exceeded/
  );

  db.prepare(
    "update order_item set return_requested_quantity = 3 where id = 'i1'"
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          "update order_item set return_received_quantity = 4 where id = 'i1'"
        )
        .run(),
    /quantity_exceeded/
  );
});

test("fulfillment transition guards reject invalid state changes", () => {
  const db = createDatabase();
  db.prepare("insert into fulfillment (id) values ('f1')").run();

  assert.throws(
    () =>
      db
        .prepare(
          "update fulfillment set delivered_at = 1 where id = 'f1'"
        )
        .run(),
    /invalid_fulfillment_state/
  );

  db.prepare(
    "update fulfillment set shipped_at = 1 where id = 'f1'"
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          "update fulfillment set shipped_at = 2 where id = 'f1'"
        )
        .run(),
    /invalid_fulfillment_state/
  );
  assert.throws(
    () =>
      db
        .prepare(
          "update fulfillment set canceled_at = 1 where id = 'f1'"
        )
        .run(),
    /invalid_fulfillment_state/
  );
});

test("return receipt caps and cancel-after-receipt guards", () => {
  const db = createDatabase();
  db.prepare(
    "insert into order_return (id) values ('ret1')"
  ).run();
  db.prepare(
    "insert into order_return_item (id, return_id, quantity) values ('ri1', 'ret1', 2)"
  ).run();

  assert.throws(
    () =>
      db
        .prepare(
          "update order_return_item set received_quantity = 3 where id = 'ri1'"
        )
        .run(),
    /invalid_return_state/
  );
  assert.throws(
    () =>
      db
        .prepare(
          "update order_return_item set damaged_quantity = 1 where id = 'ri1'"
        )
        .run(),
    /invalid_return_state/
  );

  db.prepare(
    "update order_return_item set received_quantity = 1, damaged_quantity = 1 where id = 'ri1'"
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          "update order_return set canceled_at = 1 where id = 'ret1'"
        )
        .run(),
    /invalid_return_state/
  );
});

test("promotion usage and campaign budget cannot exceed limits", () => {
  const db = createDatabase();
  db.prepare(
    "insert into promotion (id, \"limit\") values ('promo1', 2)"
  ).run();
  db.prepare(
    "update promotion set used = 2 where id = 'promo1'"
  ).run();
  assert.throws(
    () =>
      db
        .prepare("update promotion set used = 3 where id = 'promo1'")
        .run(),
    /promotion_usage_limit/
  );

  db.prepare(
    "insert into campaign (id, budget_limit) values ('camp1', 100)"
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          "update campaign set budget_used = 101 where id = 'camp1'"
        )
        .run(),
    /promotion_usage_limit/
  );
});

test("order status guards reject double cancel and captured-money cancel", () => {
  const db = createDatabase();
  db.prepare(
    "insert into \"order\" (id, cart_id, status, version) values ('o1', 'cart1', 'pending', 1)"
  ).run();

  assert.throws(
    () =>
      db
        .prepare(
          "update \"order\" set version = 3 where id = 'o1'"
        )
        .run(),
    /invalid_order_state/
  );

  db.prepare(
    "update \"order\" set status = 'canceled' where id = 'o1'"
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          "update \"order\" set status = 'canceled' where id = 'o1'"
        )
        .run(),
    /invalid_order_state/
  );

  db.prepare(
    "insert into \"order\" (id, cart_id, status, version) values ('o2', 'cart2', 'pending', 1)"
  ).run();
  db.prepare(
    "insert into payment_collection (id, order_id, cart_id, amount) values ('pc2', 'o2', 'cart2', 100)"
  ).run();
  db.prepare(
    "insert into payment (id, payment_collection_id, amount) values ('p2', 'pc2', 100)"
  ).run();
  db.prepare(
    "insert into capture (id, payment_id, amount) values ('c2', 'p2', 100)"
  ).run();

  assert.throws(
    () =>
      db
        .prepare(
          "update \"order\" set status = 'canceled' where id = 'o2'"
        )
        .run(),
    /invalid_order_state/
  );

  db.prepare(
    "insert into refund (id, payment_id, amount) values ('r2', 'p2', 100)"
  ).run();
  db.prepare(
    "update \"order\" set status = 'canceled' where id = 'o2'"
  ).run();

  // A failed refund does not cover captured money for cancellation.
  db.prepare(
    "insert into \"order\" (id, cart_id, status, version) values ('o3', 'cart3', 'pending', 1)"
  ).run();
  db.prepare(
    "insert into payment_collection (id, order_id, cart_id, amount) values ('pc3', 'o3', 'cart3', 100)"
  ).run();
  db.prepare(
    "insert into payment (id, payment_collection_id, amount) values ('p3', 'pc3', 100)"
  ).run();
  db.prepare(
    "insert into capture (id, payment_id, amount) values ('c3', 'p3', 100)"
  ).run();
  db.prepare(
    "insert into refund (id, payment_id, amount, status) values ('r3', 'p3', 100, 'failed')"
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          "update \"order\" set status = 'canceled' where id = 'o3'"
        )
        .run(),
    /invalid_order_state/
  );
  db.prepare(
    "insert into refund (id, payment_id, amount) values ('r4', 'p3', 100)"
  ).run();
  db.prepare(
    "update \"order\" set status = 'canceled' where id = 'o3'"
  ).run();
});
