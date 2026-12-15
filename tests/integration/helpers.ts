/// <reference types="@cloudflare/vitest-plugin/types" />

import { env } from "cloudflare:workers";
import {
  currency,
  customer,
  customerGroup,
  customerGroupCustomer,
  createCommerceDatabase,
  paymentCollection,
  price,
  priceList,
  priceRule,
  priceSet,
  product,
  productVariant,
  productVariantPriceSet,
  region,
  store,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";

export function testDb(): CommerceDatabase {
  return createCommerceDatabase(env.DB);
}

const FTS_TABLES = ["product_search", "product_search_localized"] as const;
const FTS_SHADOW_SUFFIXES = [
  "data",
  "idx",
  "content",
  "docsize",
  "config",
] as const;

/**
 * Empties every table between tests. Migrations are applied once per test
 * file by `tests/integration/setup.ts` (official `applyD1Migrations`), so this
 * only resets rows.
 *
 * Deleting in one batch with `defer_foreign_keys` avoids maintaining a
 * hand-written table order: SQLite checks the FKs at the end of the
 * transaction, by which point every table is empty.
 */
export async function resetDatabase(): Promise<void> {
  const ftsManagedTables = new Set<string>(
    FTS_TABLES.flatMap((table) => [
      table,
      ...FTS_SHADOW_SUFFIXES.map((suffix) => `${table}_${suffix}`),
    ])
  );
  const { results } = await env.DB.prepare(
    "select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name != 'd1_migrations'"
  ).all<{ name: string }>();

  // Exclude only the FTS virtual tables and their exact shadow tables; tables
  // like product_search_doc must be cleared normally (LIKE '_' is a wildcard,
  // so a pattern such as 'product_search_%' would also skip them).
  const tables = results
    .map(({ name }) => name)
    .filter(
      (name) =>
        !ftsManagedTables.has(name) &&
        name !== "product_search_doc" &&
        name !== "product_search_doc_content"
    );
  const docTables = ["product_search_doc_content", "product_search_doc"].filter(
    (name) => results.some((table) => table.name === name)
  );
  const statements = [
    env.DB.prepare("PRAGMA defer_foreign_keys = ON"),
    ...[...tables, ...docTables].map((name) =>
      env.DB.prepare(`DELETE FROM "${name.replaceAll('"', '""')}"`)
    ),
  ];
  await env.DB.batch(statements);

  // `product_search` and `product_search_localized` are contentless FTS5
  // tables. Deleting the product rows above runs the maintenance triggers
  // against a populated index; the documented `delete-all` command then
  // clears anything left over. Running it before the product deletes would
  // make those triggers delete missing documents, which corrupts the FTS
  // index.
  for (const ftsTable of FTS_TABLES) {
    const exists = await env.DB.prepare(
      "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?"
    )
      .bind(ftsTable)
      .first<{ present: number }>();
    if (exists) {
      await env.DB.prepare(
        `INSERT INTO "${ftsTable}"("${ftsTable}") VALUES('delete-all')`
      ).run();
    }
  }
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

export interface SeededVariant {
  db: CommerceDatabase;
  storeId: string;
  regionId: string;
  productId: string;
  variantId: string;
  basePriceId: string;
  regionalPriceId: string;
}

/**
 * Seeds a store, USD currency, region, published product, non-inventory
 * variant, a $50 base price, and a $40 override price that only applies when
 * the buyer context matches the region.
 */
export async function seedPricedVariant(): Promise<SeededVariant> {
  const db = testDb();
  const storeId = "str_test";
  const regionId = "reg_test";
  const productId = "prod_test";
  const variantId = "var_test";
  const basePriceId = "price_base";
  const regionalPriceId = "price_region";

  await db.batch([
    db.insert(store).values({
      id: storeId,
      name: "Test store",
      handle: "test-store",
    }),
    db.insert(currency).values({
      code: "usd",
      symbol: "$",
      symbolNative: "$",
      name: "US Dollar",
      decimalDigits: 2,
    }),
    db.insert(region).values({
      id: regionId,
      storeId,
      name: "US",
      currencyCode: "usd",
    }),
    db.insert(product).values({
      id: productId,
      storeId,
      title: "Test product",
      handle: "test-product",
      status: "published",
    }),
    db.insert(productVariant).values({
      id: variantId,
      storeId,
      productId,
      title: "Default",
      manageInventory: false,
    }),
    db.insert(priceSet).values({ id: "pset_test", storeId }),
    db.insert(productVariantPriceSet).values({
      variantId,
      priceSetId: "pset_test",
    }),
    db.insert(price).values({
      id: basePriceId,
      storeId,
      priceSetId: "pset_test",
      currencyCode: "usd",
      amount: 5_000,
    }),
    db.insert(priceList).values({
      id: "plist_test",
      storeId,
      title: "Regional",
      status: "active",
      type: "override",
    }),
    db.insert(price).values({
      id: regionalPriceId,
      storeId,
      priceSetId: "pset_test",
      priceListId: "plist_test",
      currencyCode: "usd",
      amount: 4_000,
      rulesCount: 1,
    }),
    db.insert(priceRule).values({
      id: "prule_test",
      storeId,
      priceId: regionalPriceId,
      attribute: "region.id",
      value: regionId,
      operator: "eq",
    }),
  ] as never);

  return {
    db,
    storeId,
    regionId,
    productId,
    variantId,
    basePriceId,
    regionalPriceId,
  };
}

export interface SeededCustomerGroup {
  customerId: string;
  groupId: string;
  groupPriceId: string;
}

/**
 * Adds a buyer, a customer group, and a $30 override price gated on that
 * group. Requires the store/prices seeded by {@link seedPricedVariant}.
 */
export async function seedCustomerGroupPricing(
  db: CommerceDatabase,
  storeId: string
): Promise<SeededCustomerGroup> {
  const customerId = "cus_test";
  const groupId = "cusgrp_test";
  const groupPriceId = "price_group";

  await db.batch([
    db.insert(customer).values({
      id: customerId,
      storeId,
      email: "buyer@example.com",
    }),
    db.insert(customerGroup).values({
      id: groupId,
      storeId,
      name: "VIP",
    }),
    db.insert(customerGroupCustomer).values({
      id: "cusgrpmem_test",
      storeId,
      customerGroupId: groupId,
      customerId,
    }),
    db.insert(priceList).values({
      id: "plist_group",
      storeId,
      title: "Group",
      status: "active",
      type: "override",
    }),
    db.insert(price).values({
      id: groupPriceId,
      storeId,
      priceSetId: "pset_test",
      priceListId: "plist_group",
      currencyCode: "usd",
      amount: 3_000,
      rulesCount: 1,
    }),
    db.insert(priceRule).values({
      id: "prule_group",
      storeId,
      priceId: groupPriceId,
      attribute: "customer.groups.id",
      value: groupId,
      operator: "eq",
    }),
  ] as never);

  return { customerId, groupId, groupPriceId };
}

/** A provider fake that records calls and returns deterministic references. */
export interface FakeProviderCalls {
  created: number;
  authorized: number;
  captured: number;
  refunded: number;
  canceled: number;
}

export function createFakeExternalProvider(
  options: { refundStatus?: string } = {}
) {
  const calls: FakeProviderCalls = {
    created: 0,
    authorized: 0,
    captured: 0,
    refunded: 0,
    canceled: 0,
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
          data: {
            provider: "fake",
            refund_id: `re_${sequence}`,
            ...(options.refundStatus
              ? { provider_status: options.refundStatus }
              : {}),
          },
        };
      },
      async cancelAuthorization() {
        calls.canceled += 1;
      },
    },
  };
}
