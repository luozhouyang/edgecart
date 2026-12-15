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
  metafield,
  metafieldDefinition,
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
  await seedCustomerMetafields(storeId);
});

async function seedCustomers(targetStoreId: string): Promise<void> {
  await db.insert(customer).values([
    {
      id: "cus_alice",
      storeId: targetStoreId,
      email: "alice@example.com",
      firstName: "Alice",
      lastName: "Smith",
      createdAt: new Date(NOW - 10 * DAY),
    },
    {
      id: "cus_bob",
      storeId: targetStoreId,
      email: "bob@other.org",
      firstName: "Bob",
      lastName: "Jones",
      createdAt: new Date(NOW - 5 * DAY),
    },
    {
      id: "cus_carol",
      storeId: targetStoreId,
      email: null,
      firstName: "Carol",
      lastName: "Lee",
      createdAt: new Date(NOW - 1 * DAY),
    },
  ]);

  // Alice has a default US shipping address, a non-default FR address that
  // is also her default billing address, and a non-default CA address.
  // Country rules must inspect only the default address and must use an
  // EXISTS subquery so extra addresses never multiply her.
  await db.insert(customerAddress).values([
    {
      id: "addr_alice_us_1",
      storeId: targetStoreId,
      customerId: "cus_alice",
      address1: "1 Main St",
      countryCode: "US",
      isDefaultShipping: true,
    },
    {
      id: "addr_alice_fr",
      storeId: targetStoreId,
      customerId: "cus_alice",
      address1: "2 Main St",
      countryCode: "FR",
      isDefaultBilling: true,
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
      isDefaultShipping: true,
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


async function seedCustomerMetafields(targetStoreId: string): Promise<void> {
  await db.insert(metafieldDefinition).values([
    {
      id: "mfdef_profile_tier",
      storeId: targetStoreId,
      ownerType: "customer",
      namespace: "profile",
      key: "tier",
      name: "Tier",
      type: "single_line_text",
    },
    {
      id: "mfdef_profile_points",
      storeId: targetStoreId,
      ownerType: "customer",
      namespace: "profile",
      key: "points",
      name: "Points",
      type: "integer",
    },
    {
      id: "mfdef_profile_spend",
      storeId: targetStoreId,
      ownerType: "customer",
      namespace: "profile",
      key: "spend",
      name: "Spend",
      type: "decimal",
    },
    {
      id: "mfdef_profile_newsletter",
      storeId: targetStoreId,
      ownerType: "customer",
      namespace: "profile",
      key: "newsletter",
      name: "Newsletter",
      type: "boolean",
    },
    {
      id: "mfdef_profile_anniversary",
      storeId: targetStoreId,
      ownerType: "customer",
      namespace: "profile",
      key: "anniversary",
      name: "Anniversary",
      type: "date",
    },
    {
      id: "mfdef_profile_joined_at",
      storeId: targetStoreId,
      ownerType: "customer",
      namespace: "profile",
      key: "joined_at",
      name: "Joined at",
      type: "date_time",
    },
    {
      id: "mfdef_profile_tags",
      storeId: targetStoreId,
      ownerType: "customer",
      namespace: "profile",
      key: "tags",
      name: "Tags",
      type: "list.single_line_text",
    },
    {
      id: "mfdef_profile_scores",
      storeId: targetStoreId,
      ownerType: "customer",
      namespace: "profile",
      key: "scores",
      name: "Scores",
      type: "list.integer",
    },
    {
      id: "mfdef_profile_meta",
      storeId: targetStoreId,
      ownerType: "customer",
      namespace: "profile",
      key: "meta",
      name: "Meta",
      type: "json",
    },
  ]);

  await db.insert(metafield).values([
    {
      id: "mf_alice_tier",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_tier",
      ownerType: "customer",
      ownerId: "cus_alice",
      value: "VIP",
    },
    {
      id: "mf_alice_points",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_points",
      ownerType: "customer",
      ownerId: "cus_alice",
      value: 500,
    },
    {
      id: "mf_alice_spend",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_spend",
      ownerType: "customer",
      ownerId: "cus_alice",
      value: 99.5,
    },
    {
      id: "mf_alice_newsletter",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_newsletter",
      ownerType: "customer",
      ownerId: "cus_alice",
      value: true,
    },
    {
      id: "mf_alice_anniversary",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_anniversary",
      ownerType: "customer",
      ownerId: "cus_alice",
      value: "2026-01-15",
    },
    {
      id: "mf_alice_joined_at",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_joined_at",
      ownerType: "customer",
      ownerId: "cus_alice",
      value: "2026-01-15T10:00:00.000Z",
    },
    {
      id: "mf_alice_tags",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_tags",
      ownerType: "customer",
      ownerId: "cus_alice",
      value: ["Wholesale", "priority"],
    },
    {
      id: "mf_alice_scores",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_scores",
      ownerType: "customer",
      ownerId: "cus_alice",
      value: [10, 20],
    },
    {
      id: "mf_alice_meta",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_meta",
      ownerType: "customer",
      ownerId: "cus_alice",
      value: { source: "import" },
    },
    {
      id: "mf_bob_tier",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_tier",
      ownerType: "customer",
      ownerId: "cus_bob",
      value: "basic",
    },
    {
      id: "mf_bob_points",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_points",
      ownerType: "customer",
      ownerId: "cus_bob",
      value: 100,
    },
    {
      id: "mf_bob_newsletter",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_newsletter",
      ownerType: "customer",
      ownerId: "cus_bob",
      value: false,
    },
    {
      id: "mf_bob_tags",
      storeId: targetStoreId,
      definitionId: "mfdef_profile_tags",
      ownerType: "customer",
      ownerId: "cus_bob",
      value: ["retail"],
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
  expect(await previewCustomerSegmentForStore(db, storeId, countryUs)).toMatchObject({ count: 1 });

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
  ).toMatchObject({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.country", operator: "ne", value: "US" }])
    )
  ).toMatchObject({ count: 2 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.orders_count", operator: "gte", value: 2 }])
    )
  ).toMatchObject({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.total_spent", operator: "gt", value: 1_000 }])
    )
  ).toMatchObject({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        { field: "customer.email_domain", operator: "eq", value: "example.com" },
      ])
    )
  ).toMatchObject({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.email", operator: "contains", value: "LIC" }])
    )
  ).toMatchObject({ count: 1 });

  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        { field: "customer.email", operator: "starts_with", value: "bob@" },
      ])
    )
  ).toMatchObject({ count: 1 });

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
  ).toMatchObject({ count: 2 });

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
  ).toMatchObject({ count: 1 });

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
  ).toMatchObject({ count: 2 });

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
  ).toMatchObject({ count: 0 });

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
  ).toMatchObject({ count: 1 });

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
  ).toMatchObject({ count: 2 });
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
    isDefaultShipping: true,
  });

  expect(await previewCustomerSegmentForStore(db, storeId, countryUs)).toMatchObject({ count: 2 });
  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        { field: "customer.country", operator: "in", value: ["us", "CA"] },
      ])
    )
  ).toMatchObject({ count: 2 });
  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.country", operator: "ne", value: "US" }])
    )
  ).toMatchObject({ count: 2 });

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

  expect(await previewCustomerSegmentForStore(db, storeId, hundredRule)).toMatchObject({ count: 1 });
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
  ).toMatchObject({ count: 2 });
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
  expect(await previewCustomerSegmentForStore(db, storeId, zeroOrders)).toMatchObject({ count: 1 });
  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.total_spent", operator: "lte", value: 0 }])
    )
  ).toMatchObject({ count: 1 });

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

  const preview = await previewCustomerSegmentForStore(
    db,
    storeId,
    segment.rules
  );
  expect(preview.count).toBe(25);
  expect(preview.sample).toHaveLength(10);
  expect(preview.sample[0]).toEqual({
    id: "cus_bulk_0",
    email: "bulk-0@bulk.test",
    firstName: null,
    lastName: null,
  });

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


test("country uses the default shipping address with billing fallback", async () => {
  // Alice's default shipping is US; her FR address is only the default billing.
  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.country", operator: "eq", value: "FR" }])
    )
  ).toMatchObject({ count: 0 });
  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([{ field: "customer.country", operator: "in", value: ["CA", "FR"] }])
    )
  ).toMatchObject({ count: 0 });

  // A customer with only a default billing address falls back to billing.
  await db.insert(customer).values({
    id: "cus_billing_only",
    storeId,
    email: "billing@example.com",
    firstName: "Bill",
    lastName: "Only",
    createdAt: new Date(NOW),
  });
  await db.insert(customerAddress).values({
    id: "addr_billing_only_fr",
    storeId,
    customerId: "cus_billing_only",
    countryCode: "fr",
    isDefaultBilling: true,
  });

  const frRules = rules([
    { field: "customer.country", operator: "eq", value: "FR" },
  ]);
  expect(
    await previewCustomerSegmentForStore(db, storeId, frRules)
  ).toMatchObject({ count: 1 });
  const segment = await createCustomerSegmentForStore(db, storeId, {
    name: "FR default",
    rules: frRules,
  });
  const members = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    segment.id
  );
  expect(members.customers.map((row) => row.id)).toEqual(["cus_billing_only"]);
});

test("matches text fields case-insensitively and supports new operators", async () => {
  await db.insert(customer).values({
    id: "cus_mixed",
    storeId,
    email: "Mixed.Case@Example.COM",
    firstName: "MiXeD",
    lastName: "Case",
    createdAt: new Date(NOW),
  });

  const countFor = async (
    condition: CustomerSegmentRules["conditions"][number]
  ) =>
    (
      await previewCustomerSegmentForStore(db, storeId, rules([condition]))
    ).count;

  expect(
    await countFor({
      field: "customer.email",
      operator: "eq",
      value: "mixed.case@example.com",
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.email",
      operator: "contains",
      value: "MIXED.CASE",
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.email",
      operator: "ends_with",
      value: "@example.com",
    })
  ).toBe(2);
  expect(
    await countFor({
      field: "customer.email_domain",
      operator: "eq",
      value: "example.com",
    })
  ).toBe(2);
  expect(
    await countFor({
      field: "customer.first_name",
      operator: "eq",
      value: "ALICE",
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.last_name",
      operator: "starts_with",
      value: "SM",
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.last_name",
      operator: "ends_with",
      value: "ITH",
    })
  ).toBe(1);
  expect(
    await countFor({ field: "customer.first_name", operator: "exists" })
  ).toBe(4);
  expect(
    await countFor({ field: "customer.email", operator: "exists" })
  ).toBe(3);
  expect(
    await countFor({
      field: "customer.created_at",
      operator: "before",
      value: new Date(NOW - 6 * DAY).toISOString(),
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.created_at",
      operator: "after",
      value: new Date(NOW - 2 * DAY).toISOString(),
    })
  ).toBe(2);
  expect(
    await countFor({
      field: "customer.first_order_at",
      operator: "exists",
    })
  ).toBe(2);
});

test("matches customer metafield rules by definition type", async () => {
  const countFor = async (
    condition: CustomerSegmentRules["conditions"][number]
  ) =>
    (
      await previewCustomerSegmentForStore(db, storeId, rules([condition]))
    ).count;

  // Text (case-insensitive) and typeless scalar comparisons.
  expect(
    await countFor({
      field: "customer.metafield.profile.tier",
      operator: "eq",
      value: "vip",
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.tier",
      operator: "ends_with",
      value: "IP",
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.tier",
      operator: "in",
      value: ["basic"],
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.tier",
      operator: "ne",
      value: "vip",
    })
  ).toBe(1);

  // Numeric definitions use numeric comparison.
  expect(
    await countFor({
      field: "customer.metafield.profile.points",
      operator: "gte",
      value: 400,
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.points",
      operator: "in",
      value: [100],
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.spend",
      operator: "gt",
      value: 99,
    })
  ).toBe(1);

  // Boolean definitions.
  expect(
    await countFor({
      field: "customer.metafield.profile.newsletter",
      operator: "eq",
      value: true,
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.newsletter",
      operator: "eq",
      value: "false",
    })
  ).toBe(1);

  // Date and date_time definitions.
  expect(
    await countFor({
      field: "customer.metafield.profile.anniversary",
      operator: "before",
      value: "2026-02-01",
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.anniversary",
      operator: "after",
      value: "2026-02-01",
    })
  ).toBe(0);
  expect(
    await countFor({
      field: "customer.metafield.profile.joined_at",
      operator: "after",
      value: "2026-01-01T00:00:00Z",
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.anniversary",
      operator: "within_last_days",
      value: 3650,
    })
  ).toBe(1);

  // List definitions use membership semantics.
  expect(
    await countFor({
      field: "customer.metafield.profile.tags",
      operator: "contains",
      value: "WHOLESALE",
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.tags",
      operator: "eq",
      value: "priority",
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.tags",
      operator: "nin",
      value: ["wholesale"],
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.scores",
      operator: "gte",
      value: 15,
    })
  ).toBe(1);
  expect(
    await countFor({
      field: "customer.metafield.profile.scores",
      operator: "in",
      value: [10],
    })
  ).toBe(1);

  // Exists semantics.
  expect(
    await countFor({
      field: "customer.metafield.profile.tier",
      operator: "exists",
    })
  ).toBe(2);
  expect(
    await countFor({
      field: "customer.metafield.profile.meta",
      operator: "exists",
    })
  ).toBe(1);

  // Unknown definitions and type mismatches fail safe, including negative ops.
  expect(
    await countFor({
      field: "customer.metafield.profile.missing",
      operator: "eq",
      value: "x",
    })
  ).toBe(0);
  expect(
    await countFor({
      field: "customer.metafield.profile.missing",
      operator: "ne",
      value: "x",
    })
  ).toBe(0);
  expect(
    await countFor({
      field: "customer.metafield.profile.missing",
      operator: "nin",
      value: ["x"],
    })
  ).toBe(0);
  expect(
    await countFor({
      field: "customer.metafield.profile.points",
      operator: "contains",
      value: "5",
    })
  ).toBe(0);

  const segment = await createCustomerSegmentForStore(db, storeId, {
    name: "Metafield VIP",
    rules: rules([
      {
        field: "customer.metafield.profile.tier",
        operator: "eq",
        value: "vip",
      },
    ]),
  });
  const members = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    segment.id
  );
  expect(members.count).toBe(1);
  expect(members.customers[0]?.id).toBe("cus_alice");
  await expect(
    customerMatchesSegmentForStore(db, storeId, segment.id, "cus_alice")
  ).resolves.toBe(true);
  await expect(
    customerMatchesSegmentForStore(db, storeId, segment.id, "cus_bob")
  ).resolves.toBe(false);
});

test("metafield rules are store scoped and ignore deleted definitions and values", async () => {
  await db.insert(metafieldDefinition).values([
    {
      id: "mfdef_profile_badge",
      storeId,
      ownerType: "customer",
      namespace: "profile",
      key: "badge",
      name: "Badge",
      type: "single_line_text",
    },
    {
      id: "mfdef_profile_retired",
      storeId,
      ownerType: "customer",
      namespace: "profile",
      key: "retired",
      name: "Retired",
      type: "single_line_text",
    },
  ]);
  await db.insert(metafield).values([
    {
      id: "mf_alice_badge",
      storeId,
      definitionId: "mfdef_profile_badge",
      ownerType: "customer",
      ownerId: "cus_alice",
      value: "gold",
    },
    {
      id: "mf_alice_retired",
      storeId,
      definitionId: "mfdef_profile_retired",
      ownerType: "customer",
      ownerId: "cus_alice",
      value: "old",
    },
  ]);

  const badgeRules = rules([
    {
      field: "customer.metafield.profile.badge",
      operator: "eq",
      value: "gold",
    },
  ]);
  expect(
    await previewCustomerSegmentForStore(db, storeId, badgeRules)
  ).toMatchObject({ count: 1 });

  await db.insert(store).values({
    id: "str_other",
    name: "Other store",
    handle: "other-store",
  });
  await db.insert(metafieldDefinition).values({
    id: "mfdef_other_badge",
    storeId: "str_other",
    ownerType: "customer",
    namespace: "profile",
    key: "badge",
    name: "Badge",
    type: "single_line_text",
  });
  await db.insert(customer).values({
    id: "cus_other",
    storeId: "str_other",
    email: "other@example.com",
    createdAt: new Date(NOW),
  });
  await db.insert(metafield).values({
    id: "mf_other_badge",
    storeId: "str_other",
    definitionId: "mfdef_other_badge",
    ownerType: "customer",
    ownerId: "cus_other",
    value: "gold",
  });

  const mainPreview = await previewCustomerSegmentForStore(
    db,
    storeId,
    badgeRules
  );
  expect(mainPreview).toMatchObject({ count: 1 });
  expect(mainPreview.sample[0]?.id).toBe("cus_alice");
  const otherPreview = await previewCustomerSegmentForStore(
    db,
    "str_other",
    badgeRules
  );
  expect(otherPreview).toMatchObject({ count: 1 });
  expect(otherPreview.sample[0]?.id).toBe("cus_other");

  await db
    .update(metafield)
    .set({ deletedAt: new Date() })
    .where(eq(metafield.id, "mf_alice_badge"));
  expect(
    await previewCustomerSegmentForStore(db, storeId, badgeRules)
  ).toMatchObject({ count: 0 });
  expect(
    await previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        {
          field: "customer.metafield.profile.badge",
          operator: "ne",
          value: "gold",
        },
      ])
    )
  ).toMatchObject({ count: 0 });

  const retiredExists = rules([
    {
      field: "customer.metafield.profile.retired",
      operator: "exists",
    },
  ]);
  expect(
    await previewCustomerSegmentForStore(db, storeId, retiredExists)
  ).toMatchObject({ count: 1 });
  await db
    .update(metafieldDefinition)
    .set({ deletedAt: new Date() })
    .where(eq(metafieldDefinition.id, "mfdef_profile_retired"));
  expect(
    await previewCustomerSegmentForStore(db, storeId, retiredExists)
  ).toMatchObject({ count: 0 });

  await expect(
    previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        {
          field:
            "customer.metafield.profile.badge'; drop table metafield; --" as never,
          operator: "eq",
          value: "gold",
        },
      ])
    )
  ).rejects.toMatchObject({ type: "invalid_data" });
});


test("metafield exists rules near the parameter budget stay within D1 limits", async () => {
  const existsConditions = (
    count: number
  ): CustomerSegmentRules["conditions"] =>
    Array.from({ length: count }, (_, index) => ({
      field:
        index % 2 === 0
          ? "customer.metafield.profile.tier"
          : "customer.metafield.profile.points",
      operator: "exists" as const,
    }));

  const nearBudgetRules = rules(existsConditions(22));
  expect(
    await previewCustomerSegmentForStore(db, storeId, nearBudgetRules)
  ).toMatchObject({ count: 2 });

  const segment = await createCustomerSegmentForStore(db, storeId, {
    name: "Near budget exists",
    rules: nearBudgetRules,
  });
  const members = await listCustomerSegmentMembersForStore(
    db,
    storeId,
    segment.id
  );
  expect(members.count).toBe(2);
  expect(members.customers.map((row) => row.id).sort()).toEqual([
    "cus_alice",
    "cus_bob",
  ]);
  await expect(
    customerMatchesSegmentForStore(db, storeId, segment.id, "cus_alice")
  ).resolves.toBe(true);

  const overBudgetRules = rules(existsConditions(23));
  await expect(
    previewCustomerSegmentForStore(db, storeId, overBudgetRules)
  ).rejects.toMatchObject({ type: "invalid_data" });
  await expect(
    createCustomerSegmentForStore(db, storeId, {
      name: "Over budget exists",
      rules: overBudgetRules,
    })
  ).rejects.toMatchObject({ type: "invalid_data" });

  await expect(
    previewCustomerSegmentForStore(
      db,
      storeId,
      rules([
        {
          field: "customer.metafield.profile.tier",
          operator: "contains",
          value: "a".repeat(321),
        },
      ])
    )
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
  expect(await previewCustomerSegmentForStore(db, storeId, inGroup)).toMatchObject({ count: 1 });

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
  ).toMatchObject({ count: 2 });

  await db
    .update(customerGroup)
    .set({ deletedAt: new Date() })
    .where(eq(customerGroup.id, "cusgrp_vip"));

  expect(await previewCustomerSegmentForStore(db, storeId, inGroup)).toMatchObject({ count: 0 });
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
  await expect(
    customerMatchesSegmentForStore(db, storeId, created.id, "cus_alice")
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
  ).rejects.toMatchObject({ type: "not_found" });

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
  ).toMatchObject({ count: 1 });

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
  ).rejects.toMatchObject({ type: "not_found" });
  await expect(
    listCustomerSegmentMembersForStore(db, storeId, otherSegment.id)
  ).rejects.toMatchObject({ type: "not_found" });
});
