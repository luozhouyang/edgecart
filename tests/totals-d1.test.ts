import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import {
  computeAggregateTotals,
  computeAmountTotals,
} from "../packages/commerce/src/common/totals.ts";
import { toMinor } from "../packages/commerce/src/common/money.ts";

/**
 * Simulates the checkout totals pipeline against in-memory SQLite: the same
 * integer amounts stored in D1 must reproduce identical totals after a
 * write/read round-trip.
 */
test("checkout totals survive a SQLite round-trip as integers", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    create table order_line_item (id text primary key, unit_price integer not null, quantity integer not null);
    create table order_shipping_method (id text primary key, amount integer not null);
    create table order_summary (id text primary key, version integer not null, totals text not null);
  `);

  const lines = [
    { id: "a", unitPrice: toMinor("20.50", 2), quantity: 2 },
    { id: "b", unitPrice: toMinor("9.99", 2), quantity: 3 },
  ];
  const shipping = { id: "s", amount: toMinor("5.00", 2) };

  const insertLine = db.prepare(
    "insert into order_line_item (id, unit_price, quantity) values (?, ?, ?)"
  );
  for (const line of lines) {
    insertLine.run(line.id, line.unitPrice, line.quantity);
  }
  db.prepare("insert into order_shipping_method (id, amount) values (?, ?)").run(
    shipping.id,
    shipping.amount
  );

  const rows = db
    .prepare("select unit_price, quantity from order_line_item order by id")
    .all() as { unit_price: number; quantity: number }[];
  const shippingRows = db
    .prepare("select amount from order_shipping_method")
    .all() as { amount: number }[];

  const itemTotals = rows.map((row) =>
    computeAmountTotals({
      unitAmount: row.unit_price,
      quantity: row.quantity,
      isTaxInclusive: false,
      adjustments: [],
      taxLines: [{ rate: 8.25 }],
    })
  );
  const methodTotals = shippingRows.map((row) =>
    computeAmountTotals({
      unitAmount: row.amount,
      quantity: 1,
      isTaxInclusive: false,
      adjustments: [],
      taxLines: [{ rate: 8.25 }],
    })
  );
  const totals = computeAggregateTotals(itemTotals, methodTotals);

  db.prepare(
    "insert into order_summary (id, version, totals) values (?, ?, ?)"
  ).run("sum_1", 1, JSON.stringify(totals));

  const stored = JSON.parse(
    (
      db.prepare("select totals from order_summary where id = ?").get("sum_1") as {
        totals: string;
      }
    ).totals
  );

  assert.deepEqual(stored, totals);
  assert.equal(totals.item_subtotal, 4100 + 2997);
  assert.equal(totals.shipping_total, 541);
  assert.ok(Number.isInteger(totals.total));
  assert.ok(Object.values(totals).every((value) => Number.isInteger(value)));
});

test("partial unique indexes isolate soft-deleted rows", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    create table product (id text primary key, store_id text not null, handle text not null, deleted_at integer);
    create unique index uq_product_handle on product (store_id, handle) where deleted_at is null;
  `);

  const insert = db.prepare(
    "insert into product (id, store_id, handle, deleted_at) values (?, ?, ?, ?)"
  );
  insert.run("p1", "s1", "tee", null);
  insert.run("p2", "s1", "tee", 1);

  assert.throws(() => insert.run("p3", "s1", "tee", null), /UNIQUE/);

  db.prepare("update product set deleted_at = 1 where id = ?").run("p1");
  insert.run("p4", "s1", "tee", null);
  insert.run("p5", "s2", "tee", null);

  const active = db
    .prepare("select id from product where store_id = ? and deleted_at is null order by id")
    .all("s1") as { id: string }[];
  assert.deepEqual(active.map((row) => row.id), ["p4"]);
});

test("display_id sequence increments per store without collisions", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    create table store_sequence (
      store_id text not null,
      name text not null,
      value integer not null default 0,
      primary key (store_id, name)
    );
  `);

  const next = db.prepare(`
    insert into store_sequence (store_id, name, value) values (?, ?, 1)
    on conflict (store_id, name) do update set value = value + 1
    returning value
  `);

  const allocate = () =>
    (next.get("s1", "order_display_id") as { value: number }).value;

  assert.equal(allocate(), 1);
  assert.equal(allocate(), 2);
  assert.equal(allocate(), 3);
  assert.equal(
    (next.get("s2", "order_display_id") as { value: number }).value,
    1
  );
});

test("reservation triggers reject overselling and track reserved_quantity", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    create table inventory_level (
      id text primary key,
      inventory_item_id text not null,
      location_id text not null,
      stocked_quantity integer not null default 0,
      reserved_quantity integer not null default 0,
      deleted_at integer
    );
    create table reservation_item (
      id text primary key,
      inventory_item_id text not null,
      location_id text not null,
      quantity integer not null,
      allow_backorder integer not null default 0,
      deleted_at integer
    );

    create trigger trg_check_stock before insert on reservation_item
    when new.deleted_at is null and new.allow_backorder = 0
    begin
      select raise(abort, 'insufficient_stock')
      where coalesce((
        select stocked_quantity - reserved_quantity
        from inventory_level
        where inventory_item_id = new.inventory_item_id
          and location_id = new.location_id
          and deleted_at is null
        limit 1
      ), -1) < new.quantity;
    end;

    create trigger trg_after_insert after insert on reservation_item
    when new.deleted_at is null
    begin
      update inventory_level
      set reserved_quantity = reserved_quantity + new.quantity
      where inventory_item_id = new.inventory_item_id
        and location_id = new.location_id
        and deleted_at is null;
    end;

    create trigger trg_after_soft_delete after update of deleted_at on reservation_item
    when old.deleted_at is null and new.deleted_at is not null
    begin
      update inventory_level
      set reserved_quantity = max(0, reserved_quantity - old.quantity)
      where inventory_item_id = old.inventory_item_id
        and location_id = old.location_id
        and deleted_at is null;
    end;
  `);

  db.prepare(
    "insert into inventory_level (id, inventory_item_id, location_id, stocked_quantity) values (?, ?, ?, ?)"
  ).run("lvl", "item", "loc", 5);

  const reserve = db.prepare(
    "insert into reservation_item (id, inventory_item_id, location_id, quantity) values (?, ?, ?, ?)"
  );

  reserve.run("r1", "item", "loc", 2);
  assert.equal(
    (
      db
        .prepare("select reserved_quantity from inventory_level where id = 'lvl'")
        .get() as { reserved_quantity: number }
    ).reserved_quantity,
    2
  );

  assert.throws(() => reserve.run("r2", "item", "loc", 4), /insufficient_stock/);

  reserve.run("r3", "item", "loc", 3);
  assert.equal(
    (
      db
        .prepare("select reserved_quantity from inventory_level where id = 'lvl'")
        .get() as { reserved_quantity: number }
    ).reserved_quantity,
    5
  );

  db.prepare("update reservation_item set deleted_at = 1 where id = 'r1'").run();
  assert.equal(
    (
      db
        .prepare("select reserved_quantity from inventory_level where id = 'lvl'")
        .get() as { reserved_quantity: number }
    ).reserved_quantity,
    3
  );
});
