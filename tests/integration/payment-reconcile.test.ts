import { beforeEach, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import type { PaymentCollectionRow } from "../../packages/commerce/src/dto/payment.ts";
import {
  cancelActivePaymentSessionsForAmountChange,
  manualPaymentProvider,
  type PaymentProvider,
  type PaymentProviderOptions,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, seedPaymentCollection } from "./helpers";

beforeEach(resetDatabase);

async function insertSession(
  id: string,
  amount: number,
  providerId: string,
  storeId: string,
  collectionId: string
): Promise<void> {
  await env.DB.prepare(
    `insert into payment_session
       (id, store_id, payment_collection_id, currency_code, amount, provider_id)
     values (?, ?, ?, 'usd', ?, ?)`
  )
    .bind(id, storeId, collectionId, amount, providerId)
    .run();
}

function collection(overrides: {
  amount: number;
  authorizedAmount: number;
}): PaymentCollectionRow {
  return {
    id: "paycol_test",
    storeId: "str_test",
    amount: overrides.amount,
    authorizedAmount: overrides.authorizedAmount,
  } as PaymentCollectionRow;
}

test("cancels sessions that do not match the new outstanding amount", async () => {
  const { db, storeId, collectionId } = await seedPaymentCollection();
  // The session was created for the 6,000 outstanding after a 4,000
  // authorization. Dropping the collection total to 6,000 leaves only 2,000
  // outstanding, so the 6,000 intent must be canceled even though it equals
  // the new collection total.
  await insertSession("ps_1", 6_000, "manual", storeId, collectionId);

  const canceled = await cancelActivePaymentSessionsForAmountChange(
    db,
    storeId,
    collection({ amount: 10_000, authorizedAmount: 4_000 }),
    6_000
  );

  expect(canceled).toBe(1);
  const row = await env.DB.prepare(
    "select status from payment_session where id = 'ps_1'"
  ).first<{ status: string }>();
  expect(row?.status).toBe("canceled");
});

test("marks each session canceled even when a later provider call fails", async () => {
  const { db, storeId, collectionId } = await seedPaymentCollection();
  // The schema allows only one active session per (collection, provider), so
  // the two rows use distinct provider ids; the resolver below serves the
  // same fake for both.
  await insertSession("ps_1", 6_000, "fake_a", storeId, collectionId);
  await insertSession("ps_2", 6_000, "fake_b", storeId, collectionId);

  let calls = 0;
  // Only cancelAuthorization is reached by this service, so the base
  // provider supplies the other operations.
  const provider: PaymentProvider = {
    ...manualPaymentProvider,
    id: "fake",
    external: true,
    supportsMultipleCaptures: false,
    async cancelAuthorization() {
      calls += 1;
      if (calls === 2) {
        throw new Error("provider unavailable");
      }
    },
  };
  const options: PaymentProviderOptions = {
    resolveProvider: () => provider,
  };

  await expect(
    cancelActivePaymentSessionsForAmountChange(
      db,
      storeId,
      collection({ amount: 10_000, authorizedAmount: 0 }),
      5_000,
      options
    )
  ).rejects.toThrow(/provider unavailable/);

  const { results } = await env.DB.prepare(
    "select status from payment_session"
  ).all<{ status: string }>();
  expect(results.map((row) => row.status).sort()).toEqual([
    "canceled",
    "pending",
  ]);
});
