import { beforeEach, expect, test } from "vitest";

import {
  createCustomerGroupForStore,
  customer,
  deleteCustomerGroupForStore,
  getCustomerGroupForStore,
  getCustomerGroupIdsForCustomer,
  listCustomerGroupCustomerIdsForStore,
  listCustomerGroupsForStore,
  parseListParams,
  updateCustomerGroupForStore,
  updateCustomerGroupMembersForStore,
} from "../../packages/commerce/src/index.ts";
import { updateCustomerGroupMembersSchema } from "../../packages/api-schemas/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

beforeEach(async () => {
  await resetDatabase();
});

const listParams = parseListParams({}, {
  defaultLimit: 20,
  allowedOrder: ["created_at", "updated_at", "name"],
  defaultOrder: { field: "created_at", direction: "desc" },
});

test("customer groups support CRUD and membership updates", async () => {
  const { db, storeId } = await seedPricedVariant();
  const customerId = "cus_group_test";
  await db.insert(customer).values({
    id: customerId,
    storeId,
    email: "group-buyer@example.com",
  });

  const group = await createCustomerGroupForStore(db, storeId, {
    name: "Wholesale",
    metadata: { tier: "gold" },
  });
  expect(group.name).toBe("Wholesale");
  expect(group.customers_count).toBe(0);
  expect(group.metadata).toEqual({ tier: "gold" });

  const withCustomer = await updateCustomerGroupMembersForStore(
    db,
    storeId,
    group.id,
    updateCustomerGroupMembersSchema.parse({
      add: [customerId, customerId],
    })
  );
  expect(withCustomer.customers_count).toBe(1);

  expect(
    await listCustomerGroupCustomerIdsForStore(db, storeId, group.id)
  ).toEqual([customerId]);
  expect(
    await getCustomerGroupIdsForCustomer(db, storeId, customerId)
  ).toEqual([group.id]);

  const listed = await listCustomerGroupsForStore(
    db,
    storeId,
    listParams,
    { q: "Whole" }
  );
  expect(listed.count).toBe(1);
  expect(listed.customerGroups[0].customers_count).toBe(1);

  const renamed = await updateCustomerGroupForStore(
    db,
    storeId,
    group.id,
    { name: "Wholesale VIP" }
  );
  expect(renamed.name).toBe("Wholesale VIP");
  expect(renamed.metadata).toEqual({ tier: "gold" });

  const cleared = await updateCustomerGroupMembersForStore(
    db,
    storeId,
    group.id,
    updateCustomerGroupMembersSchema.parse({
      remove: [customerId],
    })
  );
  expect(cleared.customers_count).toBe(0);
  expect(
    await getCustomerGroupIdsForCustomer(db, storeId, customerId)
  ).toEqual([]);

  await deleteCustomerGroupForStore(db, storeId, group.id);
  await expect(
    getCustomerGroupForStore(db, storeId, group.id)
  ).rejects.toMatchObject({ type: "not_found" });
  const afterDelete = await listCustomerGroupsForStore(
    db,
    storeId,
    listParams
  );
  expect(afterDelete.count).toBe(0);
});

test("customer group membership rejects unknown customers", async () => {
  const { db, storeId } = await seedPricedVariant();
  const group = await createCustomerGroupForStore(db, storeId, {
    name: "Wholesale",
  });

  await expect(
    updateCustomerGroupMembersForStore(
      db,
      storeId,
      group.id,
      updateCustomerGroupMembersSchema.parse({
        add: ["cus_missing"],
      })
    )
  ).rejects.toMatchObject({ type: "not_found" });
});
