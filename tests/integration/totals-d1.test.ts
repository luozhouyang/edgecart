import { beforeEach, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import {
  computeAggregateTotals,
  computeAmountTotals,
} from "../../packages/commerce/src/common/totals.ts";
import { toMinor } from "../../packages/commerce/src/common/money.ts";
import { resetDatabase } from "./helpers";

/**
 * The checkout totals pipeline against the real D1 schema: the same integer
 * amounts stored in D1 must reproduce identical totals after a write/read
 * round-trip, and the schema-level guards (partial unique indexes, display-id
 * allocation, inventory reservations) must hold on the production tables.
 */

const STORE_ID = "str_test";

type SqlValue = string | number | null;

async function run(sql: string, ...params: SqlValue[]): Promise<void> {
  await env.DB.prepare(sql).bind(...params).run();
}

/** Reads a single row; a missing row is a fixture bug, not a soft state. */
async function first<T>(sql: string, ...params: SqlValue[]): Promise<T> {
  const row = await env.DB.prepare(sql).bind(...params).first<T>();
  if (row === null) {
    throw new Error(`expected a row from: ${sql}`);
  }
  return row;
}

async function seedStoreAndCurrency(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      "insert into store (id, name, handle) values (?, 'Test', 'test-store')"
    ).bind(STORE_ID),
    env.DB.prepare(
      `insert into currency (code, symbol, symbol_native, name, decimal_digits)
       values ('usd', '$', '$', 'US Dollar', 2)`
    ),
  ]);
}

async function seedOrder(id: string, cartId: string, displayId: number) {
  await run(
    `insert into "order" (id, store_id, cart_id, display_id, currency_code)
     values (?, ?, ?, ?, 'usd')`,
    id,
    STORE_ID,
    cartId,
    displayId
  );
}

beforeEach(async () => {
  await resetDatabase();
});

test("checkout totals survive a D1 round-trip as integers", async () => {
  await seedStoreAndCurrency();
  await seedOrder("ord_1", "cart_1", 1);

  const lines = [
    { id: "a", unitPrice: toMinor("20.50", 2), quantity: 2 },
    { id: "b", unitPrice: toMinor("9.99", 2), quantity: 3 },
  ];
  const shipping = { id: "s", amount: toMinor("5.00", 2) };

  await env.DB.batch([
    ...lines.map((line) =>
      env.DB.prepare(
        `insert into order_line_item
           (id, store_id, order_id, title, unit_price, quantity)
         values (?, ?, 'ord_1', ?, ?, ?)`
      ).bind(line.id, STORE_ID, line.id, line.unitPrice, line.quantity)
    ),
    env.DB.prepare(
      `insert into order_shipping_method
         (id, store_id, order_id, name, amount)
       values (?, ?, 'ord_1', 'Standard', ?)`
    ).bind(shipping.id, STORE_ID, shipping.amount),
  ]);

  const rows = await env.DB.prepare(
    "select unit_price, quantity from order_line_item order by id"
  ).all<{ unit_price: number; quantity: number }>();
  const shippingRows = await env.DB.prepare(
    "select amount from order_shipping_method"
  ).all<{ amount: number }>();

  const itemTotals = rows.results.map((row) =>
    computeAmountTotals({
      unitAmount: row.unit_price,
      quantity: row.quantity,
      isTaxInclusive: false,
      adjustments: [],
      taxLines: [{ rate: 8.25 }],
    })
  );
  const methodTotals = shippingRows.results.map((row) =>
    computeAmountTotals({
      unitAmount: row.amount,
      quantity: 1,
      isTaxInclusive: false,
      adjustments: [],
      taxLines: [{ rate: 8.25 }],
    })
  );
  const totals = computeAggregateTotals(itemTotals, methodTotals);

  await run(
    `insert into order_summary (id, store_id, order_id, version, totals)
     values ('sum_1', ?, 'ord_1', 1, ?)`,
    STORE_ID,
    JSON.stringify(totals)
  );

  const stored = await first<{ totals: string }>(
    "select totals from order_summary where id = 'sum_1'"
  );

  expect(JSON.parse(stored.totals)).toEqual(totals);
  expect(totals.item_subtotal).toBe(4100 + 2997);
  expect(totals.shipping_total).toBe(541);
  expect(Number.isInteger(totals.total)).toBe(true);
  expect(Object.values(totals).every((value) => Number.isInteger(value))).toBe(
    true
  );
});

test("partial unique indexes isolate soft-deleted rows", async () => {
  await seedStoreAndCurrency();
  await run(
    "insert into store (id, name, handle) values ('str_2', 'Other', 'other')"
  );

  const insertProduct = (
    id: string,
    storeId: string,
    deletedAt: number | null
  ) =>
    run(
      `insert into product (id, store_id, title, handle, deleted_at)
       values (?, ?, 'Tee', 'tee', ?)`,
      id,
      storeId,
      deletedAt
    );

  await insertProduct("p1", STORE_ID, null);
  await insertProduct("p2", STORE_ID, 1);

  // `uq_product_store_handle` only covers live rows, so p2's soft-deleted
  // handle does not clash with p1; a second live row for the same handle does.
  await expect(insertProduct("p3", STORE_ID, null)).rejects.toThrow(/UNIQUE/);

  await run("update product set deleted_at = 1 where id = 'p1'");
  await insertProduct("p4", STORE_ID, null);
  await insertProduct("p5", "str_2", null);

  const active = await env.DB.prepare(
    `select id from product
     where store_id = ? and deleted_at is null order by id`
  )
    .bind(STORE_ID)
    .all<{ id: string }>();
  expect(active.results.map((row) => row.id)).toEqual(["p4"]);
});

test("display_id sequence increments per store without collisions", async () => {
  await seedStoreAndCurrency();
  await run(
    "insert into store (id, name, handle) values ('str_2', 'Other', 'other')"
  );

  // The same upsert the order service uses to allocate a display_id.
  const allocate = async (storeId: string): Promise<number> => {
    const row = await first<{ value: number }>(
      `insert into store_sequence (store_id, name, value)
       values (?, 'order_display_id', 1)
       on conflict (store_id, name) do update set value = value + 1
       returning value`,
      storeId
    );
    return row.value;
  };

  expect(await allocate(STORE_ID)).toBe(1);
  expect(await allocate(STORE_ID)).toBe(2);
  expect(await allocate(STORE_ID)).toBe(3);
  expect(await allocate("str_2")).toBe(1);
});

test("reservation triggers reject overselling and track reserved_quantity", async () => {
  await seedStoreAndCurrency();
  await env.DB.batch([
    env.DB.prepare(
      `insert into stock_location (id, store_id, name)
       values ('loc', ?, 'Warehouse')`
    ).bind(STORE_ID),
    env.DB.prepare(
      `insert into inventory_item (id, store_id, title)
       values ('item', ?, 'Item')`
    ).bind(STORE_ID),
  ]);
  await run(
    `insert into inventory_level
       (id, store_id, inventory_item_id, location_id, stocked_quantity)
     values ('lvl', ?, 'item', 'loc', 5)`,
    STORE_ID
  );

  const reserve = (id: string, quantity: number) =>
    run(
      `insert into reservation_item
         (id, store_id, inventory_item_id, location_id, quantity)
       values (?, ?, 'item', 'loc', ?)`,
      id,
      STORE_ID,
      quantity
    );
  const reserved = async (): Promise<number> => {
    const row = await first<{ reserved_quantity: number }>(
      "select reserved_quantity from inventory_level where id = 'lvl'"
    );
    return row.reserved_quantity;
  };

  await reserve("r1", 2);
  expect(await reserved()).toBe(2);

  await expect(reserve("r2", 4)).rejects.toThrow(/insufficient_stock/);

  await reserve("r3", 3);
  expect(await reserved()).toBe(5);

  // Soft-deleting a reservation releases its hold on the stock location.
  await run("update reservation_item set deleted_at = 1 where id = 'r1'");
  expect(await reserved()).toBe(3);
});
