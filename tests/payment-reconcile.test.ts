import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import type { CommerceDatabase } from "../packages/commerce/src/db.ts";
import type { PaymentCollectionRow } from "../packages/commerce/src/dto/payment.ts";
import { cancelActivePaymentSessionsForAmountChange } from "../packages/commerce/src/index.ts";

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
    create table payment_session (
      id text primary key not null,
      store_id text not null,
      payment_collection_id text not null,
      currency_code text not null,
      amount integer not null,
      provider_id text not null,
      data text,
      context text,
      status text default 'pending' not null,
      authorized_at integer,
      metadata text,
      created_at integer default 0 not null,
      updated_at integer default 0 not null
    );
  `);

  return {
    db: drizzle(sqlite) as unknown as CommerceDatabase,
    sqlite,
  };
}

function insertSession(
  sqlite: InstanceType<typeof Database>,
  id: string,
  amount: number,
  providerId: string
): void {
  sqlite
    .prepare(
      `insert into payment_session
        (id, store_id, payment_collection_id, currency_code, amount, provider_id)
       values (?, 'store_1', 'pc_1', 'usd', ?, ?)`
    )
    .run(id, amount, providerId);
}

function collection(overrides: {
  amount: number;
  authorizedAmount: number;
}): PaymentCollectionRow {
  return {
    id: "pc_1",
    storeId: "store_1",
    amount: overrides.amount,
    authorizedAmount: overrides.authorizedAmount,
  } as PaymentCollectionRow;
}

test("cancels sessions that do not match the new outstanding amount", async () => {
  const { db, sqlite } = createDatabase();
  // The session was created for the 6,000 outstanding after a 4,000
  // authorization. Dropping the collection total to 6,000 leaves only 2,000
  // outstanding, so the 6,000 intent must be canceled even though it equals
  // the new collection total.
  insertSession(sqlite, "ps_1", 6_000, "manual");

  const canceled = await cancelActivePaymentSessionsForAmountChange(
    db,
    "store_1",
    collection({ amount: 10_000, authorizedAmount: 4_000 }),
    6_000
  );

  assert.equal(canceled, 1);
  const row = sqlite
    .prepare("select status from payment_session where id = 'ps_1'")
    .get() as { status: string };
  assert.equal(row.status, "canceled");
});

test("marks each session canceled even when a later provider call fails", async () => {
  const { db, sqlite } = createDatabase();
  insertSession(sqlite, "ps_1", 6_000, "fake");
  insertSession(sqlite, "ps_2", 6_000, "fake");

  let calls = 0;
  const options = {
    resolveProvider: () =>
      ({
        id: "fake",
        external: true,
        supportsMultipleCaptures: false,
        async cancelAuthorization() {
          calls += 1;
          if (calls === 2) {
            throw new Error("provider unavailable");
          }
        },
      }) as never,
  };

  await assert.rejects(
    cancelActivePaymentSessionsForAmountChange(
      db,
      "store_1",
      collection({ amount: 10_000, authorizedAmount: 0 }),
      5_000,
      options
    ),
    /provider unavailable/
  );

  const statuses = (
    sqlite
      .prepare("select status from payment_session")
      .all() as { status: string }[]
  )
    .map((row) => row.status)
    .sort();
  assert.deepEqual(statuses, ["canceled", "pending"]);
});
