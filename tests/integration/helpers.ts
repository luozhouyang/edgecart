/// <reference types="@cloudflare/workers-types" />
/// <reference types="@cloudflare/vitest-plugin/types" />

import {
  applyD1Migrations,
  type D1Migration,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  currency,
  paymentCollection,
  store,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { drizzle } from "drizzle-orm/d1";

const migrationModules = import.meta.glob(
  "../../apps/edgecart/drizzle/migrations/*.sql",
  { query: "?raw", import: "default", eager: true }
) as Record<string, string>;

/**
 * Sorted by filename. The only order-sensitive pair is 0014 before 0015/0016;
 * the manual 0015_review_invariants migration is independent of the generated
 * 0015_black_junta index migration.
 */
export const migrations: D1Migration[] = Object.keys(migrationModules)
  .sort()
  .map((path) => ({
    name: path.split("/").pop()!,
    queries: migrationModules[path]
      .split("--> statement-breakpoint")
      .map((query) => query.trim())
      .filter((query) => query.length > 0),
  }));

export function testDb(): CommerceDatabase {
  return drizzle(env.DB) as unknown as CommerceDatabase;
}

export async function resetDatabase(): Promise<void> {
  await applyD1Migrations(env.DB, migrations);
  // The pool keeps D1 storage across tests in a file. Clear the payment
  // tables in FK-safe order so each test starts from an empty state.
  await env.DB.exec(`
    DELETE FROM payment_webhook_event;
    DELETE FROM refund;
    DELETE FROM capture;
    DELETE FROM payment;
    DELETE FROM payment_session;
    DELETE FROM payment_collection;
    DELETE FROM store;
    DELETE FROM currency;
  `);
}

export interface SeededCollection {
  db: CommerceDatabase;
  storeId: string;
  collectionId: string;
  amount: number;
  currencyCode: string;
}

export async function seedPaymentCollection(
  amount = 10_000,
  currencyCode = "usd"
): Promise<SeededCollection> {
  const db = testDb();
  const storeId = "str_test";
  const collectionId = "paycol_test";

  await db.batch([
    db.insert(store).values({
      id: storeId,
      name: "Test store",
      handle: "test-store",
    }),
    db.insert(currency).values({
      code: currencyCode,
      symbol: "$",
      symbolNative: "$",
      name: "US Dollar",
      decimalDigits: 2,
    }),
    db.insert(paymentCollection).values({
      id: collectionId,
      storeId,
      currencyCode,
      amount,
    }),
  ] as never);

  return { db, storeId, collectionId, amount, currencyCode };
}

/** A provider fake that records calls and returns deterministic references. */
export interface FakeProviderCalls {
  created: number;
  authorized: number;
  captured: number;
  refunded: number;
}

export function createFakeExternalProvider() {
  const calls: FakeProviderCalls = {
    created: 0,
    authorized: 0,
    captured: 0,
    refunded: 0,
  };
  let sequence = 0;

  return {
    calls,
    provider: {
      id: "fake",
      external: true,
      supportsMultipleCaptures: false,
      async createSession() {
        calls.created += 1;
        sequence += 1;
        return {
          data: {
            provider: "fake",
            payment_intent_id: `pi_${sequence}`,
            client_secret: `secret_${sequence}`,
          },
          status: "pending_authorization" as const,
        };
      },
      async authorizeSession() {
        calls.authorized += 1;
        return {
          status: "authorized" as const,
          data: {
            provider: "fake",
            payment_intent_id: "pi_authorized",
            provider_status: "requires_capture",
          },
        };
      },
      async capture() {
        calls.captured += 1;
        sequence += 1;
        return {
          reference: `ch_${sequence}`,
          data: { provider: "fake", charge_id: `ch_${sequence}` },
        };
      },
      async refund() {
        calls.refunded += 1;
        sequence += 1;
        return {
          reference: `re_${sequence}`,
          data: { provider: "fake", refund_id: `re_${sequence}` },
        };
      },
    },
  };
}
