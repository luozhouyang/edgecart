import { eq } from "drizzle-orm";
import { beforeEach, expect, test } from "vitest";
import {
  customer,
  customerSegment,
  customerStats,
  metafield,
  metafieldDefinition,
  store,
  type SegmentRules,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, testDb } from "./helpers";

const db = testDb();
const storeId = "str_phase4_test";

beforeEach(async () => {
  await resetDatabase();
  await db.insert(store).values({
    id: storeId,
    name: "Phase 4 Store",
    handle: "phase-4-store",
  });
});

async function expectUniqueViolation(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const cause = (error as { cause?: unknown }).cause;
    const message = `${(error as Error).message} ${
      cause instanceof Error ? cause.message : String(cause ?? "")
    }`;
    expect(message).toMatch(/UNIQUE constraint failed/);
    return;
  }
  throw new Error("expected a UNIQUE constraint violation");
}

async function seedDefinition(id: string, overrides: Partial<typeof metafieldDefinition.$inferInsert> = {}) {
  await db.insert(metafieldDefinition).values({
    id,
    storeId,
    ownerType: "product",
    namespace: "specs",
    key: "material",
    name: "Material",
    type: "single_line_text",
    ...overrides,
  });
}

test("metafield definitions enforce active uniqueness and allow reuse after soft delete", async () => {
  await seedDefinition("mfdef_1");
  await expectUniqueViolation(seedDefinition("mfdef_2"));

  await db
    .update(metafieldDefinition)
    .set({ deletedAt: new Date() })
    .where(eq(metafieldDefinition.id, "mfdef_1"));
  await seedDefinition("mfdef_2");
  const rows = await db.select().from(metafieldDefinition);
  expect(rows).toHaveLength(2);
  expect(rows[0]?.storefrontVisibility).toBe("none");
  expect(rows[0]?.validations).toBeNull();
});

test("metafields enforce one active value per definition and owner, and cascade on definition delete", async () => {
  await seedDefinition("mfdef_value");
  await db.insert(metafield).values({
    id: "mf_1",
    storeId,
    definitionId: "mfdef_value",
    ownerType: "product",
    ownerId: "prod_1",
    value: "cotton",
  });
  await expectUniqueViolation(
    db.insert(metafield).values({
      id: "mf_2",
      storeId,
      definitionId: "mfdef_value",
      ownerType: "product",
      ownerId: "prod_1",
      value: "wool",
    })
  );

  await db
    .update(metafield)
    .set({ deletedAt: new Date() })
    .where(eq(metafield.id, "mf_1"));
  await db.insert(metafield).values({
    id: "mf_2",
    storeId,
    definitionId: "mfdef_value",
    ownerType: "product",
    ownerId: "prod_1",
    value: "wool",
  });

  await db.delete(metafieldDefinition).where(eq(metafieldDefinition.id, "mfdef_value"));
  const remaining = await db.select().from(metafield);
  expect(remaining).toHaveLength(0);
});

test("customer_stats defaults to zero, upserts on the composite key and cascades on customer delete", async () => {
  await db.insert(customer).values({
    id: "cus_phase4",
    storeId,
    email: "phase4@example.com",
  });
  await db.insert(customerStats).values({
    storeId,
    customerId: "cus_phase4",
  });
  const [initial] = await db.select().from(customerStats);
  expect(initial).toMatchObject({ ordersCount: 0, totalSpent: 0 });

  await db
    .insert(customerStats)
    .values({
      storeId,
      customerId: "cus_phase4",
      ordersCount: 1,
      totalSpent: 5000,
      firstOrderAt: new Date("2026-01-01T00:00:00Z"),
      lastOrderAt: new Date("2026-01-01T00:00:00Z"),
    })
    .onConflictDoUpdate({
      target: [customerStats.storeId, customerStats.customerId],
      set: { ordersCount: 1, totalSpent: 5000 },
    });
  const [updated] = await db.select().from(customerStats);
  expect(updated).toMatchObject({ ordersCount: 1, totalSpent: 5000 });

  await db.delete(customer).where(eq(customer.id, "cus_phase4"));
  expect(await db.select().from(customerStats)).toHaveLength(0);
});

test("customer segments enforce active name uniqueness per store", async () => {
  const rules: SegmentRules = {
    match: "all",
    conditions: [{ field: "customer.orders_count", operator: "gte", value: 2 }],
  };
  await db.insert(customerSegment).values({
    id: "cusseg_1",
    storeId,
    name: "VIP",
    rules,
  });
  await expectUniqueViolation(
    db.insert(customerSegment).values({
      id: "cusseg_2",
      storeId,
      name: "VIP",
      rules,
    })
  );

  await db
    .update(customerSegment)
    .set({ deletedAt: new Date() })
    .where(eq(customerSegment.id, "cusseg_1"));
  await db.insert(customerSegment).values({
    id: "cusseg_2",
    storeId,
    name: "VIP",
    rules,
  });
  const rows = await db.select().from(customerSegment);
  expect(rows).toHaveLength(2);
  expect(rows[1]?.rules).toEqual(rules);
});

