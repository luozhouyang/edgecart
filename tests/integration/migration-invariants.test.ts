import { beforeEach, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import {
  MAX_IN_ARRAY_SIZE,
  chunk,
  inChunks,
} from "../../packages/commerce-core/src/index.ts";
import type { RefundStatus } from "@edgecart/contract";

import { resetDatabase } from "./helpers";

/**
 * Exercises the real trigger invariants from the Drizzle migrations against
 * the fully migrated D1 database. A rejected write surfaces as a failed D1
 * statement, so each guard is asserted as a rejected promise carrying the
 * trigger's RAISE(ABORT, ...) message.
 */

const STORE_ID = "str_test";

type SqlValue = string | number | null;

async function run(sql: string, ...params: SqlValue[]): Promise<void> {
  await env.DB.prepare(sql).bind(...params).run();
}

async function seedOrder(
  cartId: string,
  orderId: string,
  displayId: number
): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      "insert into cart (id, store_id, currency_code) values (?, ?, 'usd')"
    ).bind(cartId, STORE_ID),
    env.DB.prepare(
      `insert into "order" (id, store_id, cart_id, display_id, currency_code)
       values (?, ?, ?, ?, 'usd')`
    ).bind(orderId, STORE_ID, cartId, displayId),
  ]);
}

async function seedLineItem(
  id: string,
  orderId: string,
  quantity: number
): Promise<void> {
  await run(
    `insert into order_line_item
       (id, store_id, order_id, title, quantity, unit_price)
     values (?, ?, ?, 'Item', ?, 0)`,
    id,
    STORE_ID,
    orderId,
    quantity
  );
}

async function seedCollection(
  id: string,
  amount: number,
  options: { orderId?: string } = {}
): Promise<void> {
  await run(
    `insert into payment_collection
       (id, store_id, order_id, currency_code, amount)
     values (?, ?, ?, 'usd', ?)`,
    id,
    STORE_ID,
    options.orderId ?? null,
    amount
  );
}

async function seedPayment(
  id: string,
  collectionId: string,
  amount: number
): Promise<void> {
  await run(
    `insert into payment
       (id, store_id, payment_collection_id, amount, currency_code, provider_id)
     values (?, ?, ?, ?, 'usd', 'manual')`,
    id,
    STORE_ID,
    collectionId,
    amount
  );
}

async function seedCapture(
  id: string,
  paymentId: string,
  amount: number,
  idempotencyKey: string | null = null
): Promise<void> {
  await run(
    `insert into capture (id, store_id, payment_id, amount, idempotency_key)
     values (?, ?, ?, ?, ?)`,
    id,
    STORE_ID,
    paymentId,
    amount,
    idempotencyKey
  );
}

async function seedRefund(
  id: string,
  paymentId: string,
  amount: number,
  options: { status?: RefundStatus; idempotencyKey?: string | null } = {}
): Promise<void> {
  await run(
    `insert into refund
       (id, store_id, payment_id, amount, status, idempotency_key)
     values (?, ?, ?, ?, ?, ?)`,
    id,
    STORE_ID,
    paymentId,
    amount,
    options.status ?? "succeeded",
    options.idempotencyKey ?? null
  );
}

beforeEach(async () => {
  await resetDatabase();
  // Every commerce row hangs off a store and its currency.
  await env.DB.batch([
    env.DB.prepare(
      "insert into store (id, name, handle) values (?, 'Test', 'test-store')"
    ).bind(STORE_ID),
    env.DB.prepare(
      `insert into currency (code, symbol, symbol_native, name, decimal_digits)
       values ('usd', '$', '$', 'US Dollar', 2)`
    ),
  ]);
});

test("chunk helpers keep each batch under the D1 parameter limit", async () => {
  expect(MAX_IN_ARRAY_SIZE).toBe(80);
  expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  expect(() => chunk([1], 0)).toThrow(RangeError);

  const parts: number[][] = [];
  const values = Array.from({ length: 170 }, (_, index) => index);
  const result = await inChunks(values, async (part) => {
    parts.push(part);
    return part.map((value) => value * 2);
  });

  expect(parts).toHaveLength(3);
  expect(result).toEqual(values.map((value) => value * 2));
});

test("payment guards reject over-authorization, capture, and refund", async () => {
  await seedCollection("pc", 100);
  await seedPayment("p1", "pc", 60);

  await expect(seedPayment("p2", "pc", 50)).rejects.toThrow(
    /payment_amount_exceeded/
  );

  await seedPayment("p2", "pc", 40);
  await seedCapture("c1", "p1", 60);

  await expect(seedCapture("c2", "p1", 1)).rejects.toThrow(
    /payment_amount_exceeded/
  );

  await seedRefund("r1", "p1", 40);
  await expect(seedRefund("r2", "p1", 30)).rejects.toThrow(
    /payment_amount_exceeded/
  );

  // Failed refunds are audit rows and do not consume the captured amount.
  await seedRefund("r3", "p1", 60, { status: "failed" });
  await seedRefund("r4", "p1", 20);
  await expect(seedRefund("r5", "p1", 1)).rejects.toThrow(
    /payment_amount_exceeded/
  );

  await expect(
    run("update payment_collection set captured_amount = 10 where id = 'pc'")
  ).rejects.toThrow(/payment_amount_exceeded/);
});

test("refund status flips respect the captured amount", async () => {
  await seedCollection("pc", 100);
  await seedPayment("p1", "pc", 60);
  await seedCapture("c1", "p1", 60);

  // Two succeeded refunds consume the full captured amount.
  await seedRefund("r1", "p1", 40);
  await seedRefund("r2", "p1", 20);

  // Reversing one frees headroom; a new refund can take its place.
  await run("update refund set status = 'failed' where id = 'r1'");
  await seedRefund("r3", "p1", 40);

  // A late success for the reversed refund would exceed the captured amount.
  await expect(
    run("update refund set status = 'succeeded' where id = 'r1'")
  ).rejects.toThrow(/payment_amount_exceeded/);

  // Updating a succeeded refund without changing its contribution is fine.
  await run(
    "update refund set status = 'succeeded', error = 'note' where id = 'r3'"
  );
});

test("refund idempotency keys are unique per payment", async () => {
  // The refund amount trigger requires captured money to refund against.
  await seedCollection("pc1", 100);
  await seedCollection("pc2", 100);
  await seedPayment("p1", "pc1", 100);
  await seedPayment("p2", "pc2", 100);
  await seedCapture("c1", "p1", 100);
  await seedCapture("c2", "p2", 100);
  await seedRefund("r1", "p1", 10, { idempotencyKey: "key-1" });

  await expect(
    seedRefund("r2", "p1", 10, { idempotencyKey: "key-1" })
  ).rejects.toThrow(/UNIQUE constraint failed/);

  await seedRefund("r3", "p2", 10, { idempotencyKey: "key-1" });
  await seedRefund("r4", "p1", 10);
  await seedRefund("r5", "p1", 10);
});

test("capture idempotency keys are unique per payment", async () => {
  await seedCollection("pc1", 100);
  await seedPayment("p1", "pc1", 100);
  await seedCapture("c1", "p1", 10, "key-1");

  await expect(seedCapture("c2", "p1", 10, "key-1")).rejects.toThrow(
    /UNIQUE constraint failed/
  );
  await seedCapture("c3", "p1", 10);
  await seedCapture("c4", "p1", 10);
});

test("order item quantity caps reject overflowing counters", async () => {
  await seedOrder("cart_1", "ord_1", 1);
  await seedLineItem("li_1", "ord_1", 3);
  await run(
    `insert into order_item
       (id, store_id, order_id, item_id, unit_price, quantity)
     values ('i1', ?, 'ord_1', 'li_1', 0, 3)`,
    STORE_ID
  );

  await expect(
    run("update order_item set fulfilled_quantity = 4 where id = 'i1'")
  ).rejects.toThrow(/quantity_exceeded/);

  await run(
    "update order_item set return_requested_quantity = 3 where id = 'i1'"
  );
  await expect(
    run("update order_item set return_received_quantity = 4 where id = 'i1'")
  ).rejects.toThrow(/quantity_exceeded/);
});

test("fulfillment transition guards reject invalid state changes", async () => {
  await seedOrder("cart_1", "ord_1", 1);
  await run(
    `insert into fulfillment (id, store_id, order_id)
     values ('f1', ?, 'ord_1')`,
    STORE_ID
  );

  await expect(
    run("update fulfillment set delivered_at = 1 where id = 'f1'")
  ).rejects.toThrow(/invalid_fulfillment_state/);

  await run("update fulfillment set shipped_at = 1 where id = 'f1'");
  await expect(
    run("update fulfillment set shipped_at = 2 where id = 'f1'")
  ).rejects.toThrow(/invalid_fulfillment_state/);
  await expect(
    run("update fulfillment set canceled_at = 1 where id = 'f1'")
  ).rejects.toThrow(/invalid_fulfillment_state/);
});

test("return receipt caps and cancel-after-receipt guards", async () => {
  await seedOrder("cart_1", "ord_1", 1);
  await seedLineItem("li_1", "ord_1", 2);
  await run(
    `insert into order_return (id, store_id, order_id)
     values ('ret1', ?, 'ord_1')`,
    STORE_ID
  );
  await run(
    `insert into order_return_item
       (id, store_id, return_id, item_id, quantity)
     values ('ri1', ?, 'ret1', 'li_1', 2)`,
    STORE_ID
  );

  await expect(
    run("update order_return_item set received_quantity = 3 where id = 'ri1'")
  ).rejects.toThrow(/invalid_return_state/);
  await expect(
    run("update order_return_item set damaged_quantity = 1 where id = 'ri1'")
  ).rejects.toThrow(/invalid_return_state/);

  await run(
    `update order_return_item
     set received_quantity = 1, damaged_quantity = 1
     where id = 'ri1'`
  );
  await expect(
    run("update order_return set canceled_at = 1 where id = 'ret1'")
  ).rejects.toThrow(/invalid_return_state/);
});

test("promotion usage and campaign budget cannot exceed limits", async () => {
  await run(
    `insert into promotion (id, store_id, "limit")
     values ('promo1', ?, 2)`,
    STORE_ID
  );
  await run("update promotion set used = 2 where id = 'promo1'");
  await expect(
    run("update promotion set used = 3 where id = 'promo1'")
  ).rejects.toThrow(/promotion_usage_limit/);

  await run(
    `insert into campaign (id, store_id, name, budget_limit)
     values ('camp1', ?, 'Campaign', 100)`,
    STORE_ID
  );
  await expect(
    run("update campaign set budget_used = 101 where id = 'camp1'")
  ).rejects.toThrow(/promotion_usage_limit/);
});

test("order guards reject double cancel and captured-money cancel", async () => {
  await seedOrder("cart_1", "ord_1", 1);

  await expect(
    run(`update "order" set version = 3 where id = 'ord_1'`)
  ).rejects.toThrow(/invalid_order_state/);

  await run(`update "order" set status = 'canceled' where id = 'ord_1'`);
  await expect(
    run(`update "order" set status = 'canceled' where id = 'ord_1'`)
  ).rejects.toThrow(/invalid_order_state/);

  await seedOrder("cart_2", "ord_2", 2);
  await seedCollection("pc2", 100, { orderId: "ord_2" });
  await seedPayment("p2", "pc2", 100);
  await seedCapture("c2", "p2", 100);

  await expect(
    run(`update "order" set status = 'canceled' where id = 'ord_2'`)
  ).rejects.toThrow(/invalid_order_state/);

  await seedRefund("r2", "p2", 100);
  await run(`update "order" set status = 'canceled' where id = 'ord_2'`);

  // A failed refund does not cover captured money for cancellation.
  await seedOrder("cart_3", "ord_3", 3);
  await seedCollection("pc3", 100, { orderId: "ord_3" });
  await seedPayment("p3", "pc3", 100);
  await seedCapture("c3", "p3", 100);
  await seedRefund("r3", "p3", 100, { status: "failed" });
  await expect(
    run(`update "order" set status = 'canceled' where id = 'ord_3'`)
  ).rejects.toThrow(/invalid_order_state/);
  await seedRefund("r4", "p3", 100);
  await run(`update "order" set status = 'canceled' where id = 'ord_3'`);
});

test("a reservation can only be split once", async () => {
  await env.DB.batch([
    env.DB.prepare(
      "insert into stock_location (id, store_id, name) values ('loc_split', ?, 'Split')"
    ).bind(STORE_ID),
    env.DB.prepare(
      "insert into inventory_item (id, store_id, sku) values ('item_split', ?, 'SKU-SPLIT')"
    ).bind(STORE_ID),
    env.DB.prepare(
      `insert into inventory_level
         (id, store_id, inventory_item_id, location_id, stocked_quantity, reserved_quantity)
       values ('lev_split', ?, 'item_split', 'loc_split', 10, 2)`
    ).bind(STORE_ID),
    env.DB.prepare(
      `insert into reservation_item
         (id, store_id, inventory_item_id, location_id, quantity)
       values ('res_split', ?, 'item_split', 'loc_split', 2)`
    ).bind(STORE_ID),
    env.DB.prepare(
      `insert into reservation_item
         (id, store_id, inventory_item_id, location_id, quantity, split_from)
       values ('res_child_1', ?, 'item_split', 'loc_split', 1, 'res_split')`
    ).bind(STORE_ID),
  ]);

  // Concurrent fulfillments that both consumed the same unresolved
  // reservation must not both create a remainder row: the second split
  // aborts, so reserved_quantity cannot be inflated.
  await expect(
    run(
      `insert into reservation_item
         (id, store_id, inventory_item_id, location_id, quantity, split_from)
       values ('res_child_2', ?, 'item_split', 'loc_split', 1, 'res_split')`,
      STORE_ID
    )
  ).rejects.toThrow(/UNIQUE constraint/);
});

test("hard deleting a store clears search documents and contentless FTS terms", async () => {
  const productId = "prod_store_delete";
  await run(
    `insert into product (id, store_id, title, subtitle, description, handle)
     values (?, ?, 'Store Delete Jacket', 'Sub', 'A warm coat', 'store-delete-jacket')`,
    productId,
    STORE_ID
  );
  const base = await env.DB.prepare(
    "select id from product_search_doc where store_id = ? and product_id = ? and locale = ''"
  )
    .bind(STORE_ID, productId)
    .first<{ id: number }>();
  expect(base).not.toBeNull();

  await run(
    "insert into product_search_doc (store_id, product_id, locale) values (?, ?, 'fr')",
    STORE_ID,
    productId
  );
  const localeDoc = await env.DB.prepare(
    "select id from product_search_doc where store_id = ? and product_id = ? and locale = 'fr'"
  )
    .bind(STORE_ID, productId)
    .first<{ id: number }>();
  expect(localeDoc).not.toBeNull();
  await env.DB.batch([
    env.DB.prepare(
      `insert into product_search_doc_content
         (rowid, title, subtitle, description, handle)
       values (?, 'Chemise Supprimee', '', 'Une chemise', 'chemise-supprimee')`
    ).bind(localeDoc!.id),
    env.DB.prepare(
      `insert into product_search_localized
         (rowid, title, subtitle, description, handle)
       values (?, 'Chemise Supprimee', '', 'Une chemise', 'chemise-supprimee')`
    ).bind(localeDoc!.id),
  ]);

  const baseMatches = await env.DB.prepare(
    "select rowid from product_search_localized where product_search_localized match ? order by rowid"
  )
    .bind("jacket")
    .all<{ rowid: number }>();
  expect(baseMatches.results.map((row) => row.rowid)).toEqual([base!.id]);
  const localeMatches = await env.DB.prepare(
    "select rowid from product_search_localized where product_search_localized match ? order by rowid"
  )
    .bind("chemise")
    .all<{ rowid: number }>();
  expect(localeMatches.results.map((row) => row.rowid)).toEqual([
    localeDoc!.id,
  ]);

  await run("delete from store where id = ?", STORE_ID);

  const docs = await env.DB.prepare(
    "select count(*) as n from product_search_doc where store_id = ?"
  )
    .bind(STORE_ID)
    .first<{ n: number }>();
  expect(docs!.n).toBe(0);
  const content = await env.DB.prepare(
    "select count(*) as n from product_search_doc_content where rowid in (?, ?)"
  )
    .bind(base!.id, localeDoc!.id)
    .first<{ n: number }>();
  expect(content!.n).toBe(0);

  const rawJacket = await env.DB.prepare(
    "select rowid from product_search_localized where product_search_localized match ? order by rowid"
  )
    .bind("jacket")
    .all<{ rowid: number }>();
  expect(rawJacket.results).toEqual([]);
  const rawCoat = await env.DB.prepare(
    "select rowid from product_search_localized where product_search_localized match ? order by rowid"
  )
    .bind("coat")
    .all<{ rowid: number }>();
  expect(rawCoat.results).toEqual([]);
  const rawLocale = await env.DB.prepare(
    "select rowid from product_search_localized where product_search_localized match ? order by rowid"
  )
    .bind("chemise")
    .all<{ rowid: number }>();
  expect(rawLocale.results).toEqual([]);
  const rawLocaleTitle = await env.DB.prepare(
    "select rowid from product_search_localized where product_search_localized match ? order by rowid"
  )
    .bind("supprimee")
    .all<{ rowid: number }>();
  expect(rawLocaleTitle.results).toEqual([]);

  await run(
    "insert into product_search_localized(product_search_localized) values('integrity-check')"
  );
});
