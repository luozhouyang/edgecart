import { eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import {
  chunk,
  createCustomerSegmentForStore,
  customer,
  customerAddress,
  customerGroup,
  customerGroupCustomer,
  customerMatchesSegmentForStore,
  customerStats,
  deleteCustomerSegmentForStore,
  getCustomerSegmentForStore,
  listCustomerSegmentMembersForStore,
  previewCustomerSegmentForStore,
  store,
  updateCustomerSegmentForStore,
} from "../../packages/commerce/src/index.ts";
import type { CustomerSegmentRules } from "@edgecart/contract";
import { resetDatabase, seedPricedVariant, testDb } from "./helpers";

const db = testDb();
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
let storeId = "";

const countryUs: CustomerSegmentRules = {
  match: "all",
  conditions: [{ field: "customer.country", operator: "eq", value: "US" }],
};

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  storeId = seeded.storeId;
  await seedCustomers(storeId);
});

async function seedCustomers(targetStoreId: string): Promise<void> {
  await db.insert(customer).values([
    {
      id: "cus_alice",
      storeId: targetStoreId,
      email: "alice@example.com",
      firstName: "Alice",
      createdAt: new Date(NOW - 10 * DAY),
    },
    {
      id: "cus_bob",
      storeId: targetStoreId,
      email: "bob@other.org",
      firstName: "Bob",
      createdAt: new Date(NOW - 5 * DAY),
    },
    {
      id: "cus_carol",
      storeId: targetStoreId,
      email: null,
      firstName: "Carol",
      createdAt: new Date(NOW - 1 * DAY),
    },
  ]);

  // Alice has two US addresses and one Canadian address: rules must use
  // EXISTS rather than a join, so the duplicate country never multiplies her.
  await db.insert(customerAddress).values([
    {
      id: "addr_alice_us_1",
      storeId: targetStoreId,
      customerId: "cus_alice",
      address1: "1 Main St",
      countryCode: "US",
    },
    {
      id: "addr_alice_us_2",
      storeId: targetStoreId,
      customerId: "cus_alice",
      address1: "2 Main St",
      countryCode: "US",
    },
    {
      id: "addr_alice_ca",
      storeId: targetStoreId,
      customerId: "cus_alice",
      address1: "3 Main St",
      countryCode: "CA",
    },
    {
      id: "addr_bob_de",
      storeId: targetStoreId,
      customerId: "cus_bob",
      address1: "4 Main St",
      countryCode: "DE",
    },
  ]);

  await db.insert(customerStats).values([
    {
      storeId: targetStoreId,
      customerId: "cus_alice",
      ordersCount: 3,
      totalSpent: 15_000,
      firstOrderAt: new Date(NOW - 9 * DAY),
      lastOrderAt: new Date(NOW - 3 * DAY),
    },
    {
      storeId: targetStoreId,
      customerId: "cus_bob",
      ordersCount: 1,
      totalSpent: 500,
      firstOrderAt: new Date(NOW - 4 * DAY),
      lastOrderAt: new Date(NOW - 4 * DAY),
    },
  ]);
}

function rules(
  conditions: CustomerSegmentRules["conditions"],
  match: "all" | "any" = "all"
): CustomerSegmentRules {
  return { match, conditions };
}

test("previews stats, email and country rules without row amplification", async () => {
  expect(await previewCustomerSegmentForStore(db, storeId, countryUs)).toEqual({
    count: 1,
  });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        {
          field: "customer.country",
          operator: "in",
          value: ["US", "CA"],
        },
      ])
    )
  ).toEqual({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.country", operator: "ne", value: "US" }])
    )
  ).toEqual({ count: 2 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.orders_count", operator: "gte", value: 2 }])
    )
  ).toEqual({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.total_spent", operator: "gt", value: 1_000 }])
    )
  ).toEqual({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        { field: "customer.email_domain", operator: "eq", value: "example.com" },
      ])
    )
  ).toEqual({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.email", operator: "contains", value: "LIC" }])
    )
  ).toEqual({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        { field: "customer.email", operator: "starts_with", value: "bob@" },
      ])
    )
  ).toEqual({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        {
          field: "customer.last_order_at",
          operator: "within_last_days",
          value: 5,
        },
      ])
    )
  ).toEqual({ count: 2 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        {
          field: "customer.first_order_at",
          operator: "gte",
          value: new Date(NOW - 8 * DAY).toISOString(),
        },
      ])
    )
  ).toEqual({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        {
          field: "customer.email",
          operator: "in",
          value: ["alice@example.com", "bob@other.org"],
        },
      ])
    )
  ).toEqual({ count: 2 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        {
          field: "customer.email",
          operator: "nin",
          value: ["alice@example.com", "bob@other.org"],
        },
      ])
    )
  ).toEqual({ count: 0 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules(
        [
          { field: "customer.country", operator: "eq", value: "US" },
          { field: "customer.orders_count", operator: "gte", value: 2 },
        ],
        "all"
      )
    )
  ).toEqual({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules(
        [
          { field: "customer.country", operator: "eq", value: "DE" },
          { field: "customer.orders_count", operator: "gte", value: 2 },
        ],
        "any"
      )
    )
  ).toEqual({ count: 2 });
});

test("matches country rules case-insensitively", async () => {
  await db.insert(customer).values({
    id: "cus_lower",
    storeId,
    email: "lower@example.com",
    createdAt: new Date(NOW),
  });
  await db.insert(customerAddress).values({
    id: "addr_lower_us",
    storeId,
    customerId: "cus_lower",
    countryCode: "us",
  });

  expect(await previewCustomerSegmentForStore(db, storeId, countryUs)).toEqual({
    count: 2,
  });
  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        { field: "customer.country", operator: "in", value: ["us", "CA"] },
      ])
    )
  ).toEqual({ count: 2 });
  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.country", operator: "ne", value: "US" }])
    )
  ).toEqual({ count: 2 });

  const segment = await createCustomerSegmentForStore(db, storeId, {
    name: "US buyers",
    rules: countryUs,
  });
  const members = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    segment.id
  );
  expect(members.count).toBe(2);
  expect(members.customers.map((row) => row.id).sort()).toEqual([
    "cus_alice",
    "cus_lower",
  ]);
});

test("executes 100-value and multi-list rules under D1's parameter limit", async () => {
  const emails = Array.from(
    { length: 100 },
    (_, index) => `filler${index}@example.com`
  );
  emails[0] = "alice@example.com";
  const hundredRule = rules([
    { field: "customer.email", operator: "in", value: emails },
  ]);

  expect(await previewCustomerSegmentForStore(db, storeId, hundredRule)).toEqual({
    count: 1,
  });
  const segment = await createCustomerSegmentForStore(db, storeId, {
    name: "Hundred emails",
    rules: hundredRule,
  });
  const members = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    segment.id,
    { limit: 100, offset: 0 }
  );
  expect(members.count).toBe(1);
  expect(members.customers[0]?.id).toBe("cus_alice");
  await expect(
    customerMatchesSegmentForStore(db, storeId, segment.id, "cus_alice")
  ).resolves.toBe(true);
  await expect(
    customerMatchesSegmentForStore(db, storeId, segment.id, "cus_bob")
  ).resolves.toBe(false);

  const multiListRule = rules([
    {
      field: "customer.email",
      operator: "in",
      value: ["alice@example.com", "bob@other.org"],
    },
    {
      field: "customer.orders_count",
      operator: "in",
      value: [1, 3],
    },
  ]);
  expect(
    await previewCustomerSegmentForStore(db, storeId, multiListRule)
  ).toEqual({ count: 2 });
  const multiSegment = await createCustomerSegmentForStore(db, storeId, {
    name: "Multi list",
    rules: multiListRule,
  });
  const multiMembers = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    multiSegment.id
  );
  expect(multiMembers.count).toBe(2);
  expect(multiMembers.customers.map((row) => row.id).sort()).toEqual([
    "cus_alice",
    "cus_bob",
  ]);
  await expect(
    customerMatchesSegmentForStore(db, storeId, multiSegment.id, "cus_alice")
  ).resolves.toBe(true);
  await expect(
    customerMatchesSegmentForStore(db, storeId, multiSegment.id, "cus_carol")
  ).resolves.toBe(false);
});

test("treats customers without a stats row as zero for numeric rules", async () => {
  const zeroOrders = rules([
    { field: "customer.orders_count", operator: "eq", value: 0 },
  ]);
  expect(await previewCustomerSegmentForStore(db, storeId, zeroOrders)).toEqual({
    count: 1,
  });
  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.total_spent", operator: "lte", value: 0 }])
    )
  ).toEqual({ count: 1 });

  const segment = await createCustomerSegmentForStore(db, storeId, {
    name: "Never ordered",
    rules: zeroOrders,
  });
  const members = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    segment.id
  );
  expect(members.count).toBe(1);
  expect(members.customers[0]?.id).toBe("cus_carol");
  await expect(
    customerMatchesSegmentForStore(db, storeId, segment.id, "cus_carol")
  ).resolves.toBe(true);
  await expect(
    customerMatchesSegmentForStore(db, storeId, segment.id, "cus_alice")
  ).resolves.toBe(false);
});

test("lists members newest first with a bounded page size", async () => {
  const segment = await createCustomerSegmentForStore(db, storeId, {
    name: "US buyers",
    rules: countryUs,
  });

  const firstPage = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    segment.id
  );
  expect(firstPage.count).toBe(1);
  expect(firstPage.limit).toBe(20);
  expect(firstPage.offset).toBe(0);
  expect(firstPage.customers).toHaveLength(1);
  expect(firstPage.customers[0]?.id).toBe("cus_alice");
  expect(firstPage.customers[0]?.addresses).toHaveLength(3);

  const all = await createCustomerSegmentForStore(db, storeId, {
    name: "Recent buyers",
    rules: rules([
      {
        field: "customer.created_at",
        operator: "within_last_days",
        value: 30,
      },
    ]),
  });

  const allMembers = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    all.id
  );
  expect(allMembers.count).toBe(3);
  expect(allMembers.customers.map((row) => row.id)).toEqual([
    "cus_carol",
    "cus_bob",
    "cus_alice",
  ]);

  const secondPage = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    all.id,
    { limit: 2, offset: 2 }
  );
  expect(secondPage.customers.map((row) => row.id)).toEqual(["cus_alice"]);

  await expect(
    listCustomerSegmentMembersForStore(db, storeId, "cusseg_missing")
  ).rejects.toMatchObject({ type: "not_found" });
});

test("defaults member pages to 20 and caps them at 100", async () => {
  const bulk = Array.from({ length: 25 }, (_, index) => ({
    id: `cus_bulk_${index}`,
    storeId,
    email: `bulk-${index}@bulk.test`,
    createdAt: new Date(NOW - index * 1000),
  }));
  for (const part of chunk(bulk, 10)) {
    await db.insert(customer).values(part);
  }

  const segment = await createCustomerSegmentForStore(db, storeId, {
    name: "Bulk buyers",
    rules: rules([
      { field: "customer.email_domain", operator: "eq", value: "bulk.test" },
    ]),
  });

  const firstPage = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    segment.id
  );
  expect(firstPage.count).toBe(25);
  expect(firstPage.limit).toBe(20);
  expect(firstPage.customers).toHaveLength(20);
  expect(firstPage.customers[0]?.id).toBe("cus_bulk_0");

  const fullPage = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    segment.id,
    { limit: 100 }
  );
  expect(fullPage.customers).toHaveLength(25);

  for (const limit of [0, 101]) {
    await expect(
      listCustomerSegmentMembersForStore(db, storeId, segment.id, { limit })
    ).rejects.toMatchObject({ type: "invalid_data" });
  }
  await expect(
    listCustomerSegmentMembersForStore(db, storeId, segment.id, { offset: -1 })
  ).rejects.toMatchObject({ type: "invalid_data" });
});

test("matches group membership through EXISTS and ignores deleted groups", async () => {
  await db.insert(customerGroup).values({
    id: "cusgrp_vip",
    storeId,
    name: "VIP",
  });
  await db.insert(customerGroupCustomer).values({
    id: "cusgrpmem_alice",
    storeId,
    customerGroupId: "cusgrp_vip",
    customerId: "cus_alice",
  });

  const inGroup = rules([
    { field: "customer.group_ids", operator: "eq", value: "cusgrp_vip" },
  ]);
  expect(await previewCustomerSegmentForStore(db, storeId, inGroup)).toEqual({
    count: 1,
  });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        {
          field: "customer.group_ids",
          operator: "ne",
          value: "cusgrp_vip",
        },
      ])
    )
  ).toEqual({ count: 2 });

  await db
    .update(customerGroup)
    .set({ deletedAt: new Date() })
    .where(eq(customerGroup.id, "cusgrp_vip"));

  expect(await previewCustomerSegmentForStore(db, storeId, inGroup)).toEqual({
    count: 0,
  });
});

test("creates, updates, soft deletes and scopes segments per store", async () => {
  const created = await createCustomerSegmentForStore(db, storeId, {
    name: "  VIP  ",
    description: "High spenders",
    rules: countryUs,
  });
  expect(created.name).toBe("VIP");
  expect(created.description).toBe("High spenders");
  expect(created.rules).toEqual(countryUs);

  await expect(
    createCustomerSegmentForStore(db, storeId, {
      name: "VIP",
      rules: countryUs,
    })
  ).rejects.toMatchObject({ type: "duplicate_error" });

  await db.insert(store).values({
    id: "str_other",
    name: "Other store",
    handle: "other-store",
  });
  const otherStoreSegment = await createCustomerSegmentForStore(
    db,
    "str_other",
    { name: "VIP", rules: countryUs }
  );
  await expect(
    getCustomerSegmentForStore(db, "str_other", created.id)
  ).rejects.toMatchObject({ type: "not_found" });
  await expect(
    getCustomerSegmentForStore(db, storeId, otherStoreSegment.id)
  ).rejects.toMatchObject({ type: "not_found" });

  const updated = await updateCustomerSegmentForStore(
    db,
    storeId,
    created.id,
    {
      name: "VIP updated",
      description: null,
      rules: rules([
        { field: "customer.orders_count", operator: "gte", value: 3 },
      ]),
    }
  );
  expect(updated.name).toBe("VIP updated");
  expect(updated.description).toBeNull();

  const wholesale = await createCustomerSegmentForStore(db, storeId, {
    name: "Wholesale",
    rules: countryUs,
  });
  await expect(
    updateCustomerSegmentForStore(db, storeId, wholesale.id, {
      name: "VIP updated",
    })
  ).rejects.toMatchObject({ type: "duplicate_error" });

  await deleteCustomerSegmentForStore(db, storeId, created.id);
  await expect(
    getCustomerSegmentForStore(db, storeId, created.id)
  ).rejects.toMatchObject({ type: "not_found" });

  const recreated = await createCustomerSegmentForStore(db, storeId, {
    name: "VIP updated",
    rules: countryUs,
  });
  expect(recreated.id).not.toBe(created.id);

  await expect(
    createCustomerSegmentForStore(db, storeId, { name: "Empty", rules: rules([]) })
  ).rejects.toMatchObject({ type: "invalid_data" });

  await expect(
    previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        {
          field: "customer.email; drop table customer",
          operator: "eq",
          value: "x",
        } as never,
      ])
    )
  ).rejects.toMatchObject({ type: "invalid_data" });
});

test("reuses soft-deleted names and still rejects active duplicates", async () => {
  const alpha = await createCustomerSegmentForStore(db, storeId, {
    name: "Alpha",
    rules: countryUs,
  });
  const beta = await createCustomerSegmentForStore(db, storeId, {
    name: "Beta",
    rules: countryUs,
  });

  await expect(
    createCustomerSegmentForStore(db, storeId, { name: "Alpha", rules: countryUs })
  ).rejects.toMatchObject({ type: "duplicate_error" });

  // Renaming onto a soft-deleted name is allowed by the partial index.
  await deleteCustomerSegmentForStore(db, storeId, beta.id);
  const renamed = await updateCustomerSegmentForStore(db, storeId, alpha.id, {
    name: "Beta",
  });
  expect(renamed.name).toBe("Beta");

  await createCustomerSegmentForStore(db, storeId, {
    name: "Gamma",
    rules: countryUs,
  });
  await expect(
    updateCustomerSegmentForStore(db, storeId, alpha.id, { name: "Gamma" })
  ).rejects.toMatchObject({ type: "duplicate_error" });

  // The original name became free when Alpha was renamed, and a soft delete
  // frees a name again for the next create.
  const alphaAgain = await createCustomerSegmentForStore(db, storeId, {
    name: "Alpha",
    rules: countryUs,
  });
  await deleteCustomerSegmentForStore(db, storeId, alphaAgain.id);
  const reused = await createCustomerSegmentForStore(db, storeId, {
    name: "Alpha",
    rules: countryUs,
  });
  expect(reused.id).not.toBe(alphaAgain.id);
});

test("customerMatchesSegmentForStore is store scoped and cache friendly", async () => {
  const segment = await createCustomerSegmentForStore(db, storeId, {
    name: "Repeat buyers",
    rules: rules([{ field: "customer.orders_count", operator: "gte", value: 2 }]),
  });

  await expect(
    customerMatchesSegmentForStore(db, storeId, segment.id, "cus_alice")
  ).resolves.toBe(true);
  await expect(
    customerMatchesSegmentForStore(db, storeId, segment.id, "cus_bob")
  ).resolves.toBe(false);
  await expect(
    customerMatchesSegmentForStore(db, storeId, segment.id, "cus_carol")
  ).resolves.toBe(false);
  await expect(
    customerMatchesSegmentForStore(db, storeId, "cusseg_missing", "cus_alice")
  ).resolves.toBe(false);

  await db.insert(store).values({
    id: "str_other",
    name: "Other store",
    handle: "other-store",
  });
  await db.insert(customer).values({
    id: "cus_other",
    storeId: "str_other",
    email: "other@example.com",
    createdAt: new Date(NOW),
  });
  await db.insert(customerStats).values({
    storeId: "str_other",
    customerId: "cus_other",
    ordersCount: 10,
    totalSpent: 99_000,
  });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.orders_count", operator: "gte", value: 2 }])
    )
  ).toEqual({ count: 1 });

  const otherSegment = await createCustomerSegmentForStore(db, "str_other", {
    name: "Other repeat buyers",
    rules: rules([{ field: "customer.orders_count", operator: "gte", value: 2 }]),
  });
  const otherMembers = await listCustomerSegmentMembersForStore(
    db,
    "str_other",
    otherSegment.id
  );
  expect(otherMembers.count).toBe(1);
  expect(otherMembers.customers[0]?.id).toBe("cus_other");

  await expect(
    customerMatchesSegmentForStore(
      db,
      storeId,
      otherSegment.id,
      "cus_other"
    )
  ).resolves.toBe(false);
  await expect(
    listCustomerSegmentMembersForStore(db, storeId, otherSegment.id)
  ).rejects.toMatchObject({ type: "not_found" });
});
