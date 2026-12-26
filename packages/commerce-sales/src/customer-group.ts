import { and, asc, count, desc, eq, inArray, isNull, like } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import {
  inChunks,
  CommerceError,
  ID_PREFIX,
  newId,
  mergeMetadata,
  toCustomerGroupDTO,
  customer,
  customerGroup,
  customerGroupCustomer,
} from "@edgecart/commerce-core";
import type { ListParams, CommerceDatabase, CustomerGroupRow } from "@edgecart/commerce-core";
import type { CustomerGroupDTO } from "@edgecart/contract";
import type {
  CreateCustomerGroupInput,
  UpdateCustomerGroupInput,
  UpdateCustomerGroupMembersInput,
} from "@edgecart/api-schemas";

export interface CustomerGroupListResult {
  customerGroups: CustomerGroupDTO[];
  count: number;
}

async function getCustomerGroupRow(
  db: CommerceDatabase,
  storeId: string,
  groupId: string
): Promise<CustomerGroupRow> {
  const [row] = await db
    .select()
    .from(customerGroup)
    .where(
      and(
        eq(customerGroup.id, groupId),
        eq(customerGroup.storeId, storeId),
        isNull(customerGroup.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Customer group not found");
  }

  return row;
}

async function loadCustomerCounts(
  db: CommerceDatabase,
  storeId: string,
  groupIds: string[]
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (groupIds.length === 0) {
    return result;
  }

  const rows = await inChunks(groupIds, (part) =>
    db
      .select({
        groupId: customerGroupCustomer.customerGroupId,
        value: count(),
      })
      .from(customerGroupCustomer)
      .innerJoin(customer, eq(customer.id, customerGroupCustomer.customerId))
      .where(
        and(
          eq(customerGroupCustomer.storeId, storeId),
          inArray(customerGroupCustomer.customerGroupId, part),
          isNull(customer.deletedAt)
        )
      )
      .groupBy(customerGroupCustomer.customerGroupId)
  );

  for (const row of rows) {
    result.set(row.groupId, Number(row.value));
  }
  return result;
}

export async function listCustomerGroupsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { q?: string } = {}
): Promise<CustomerGroupListResult> {
  const conditions: SQL[] = [
    eq(customerGroup.storeId, storeId),
    isNull(customerGroup.deletedAt),
  ];
  if (params.q) {
    conditions.push(like(customerGroup.name, `%${params.q}%`));
  }

  const where = and(...conditions);
  const [{ value }] = await db
    .select({ value: count() })
    .from(customerGroup)
    .where(where);

  const orderColumn =
    params.order?.field === "name"
      ? customerGroup.name
      : params.order?.field === "updated_at"
        ? customerGroup.updatedAt
        : customerGroup.createdAt;
  const direction =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(customerGroup)
    .where(where)
    .orderBy(direction)
    .limit(params.limit)
    .offset(params.offset);

  const counts = await loadCustomerCounts(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  return {
    customerGroups: rows.map((row) =>
      toCustomerGroupDTO(row, counts.get(row.id) ?? 0)
    ),
    count: Number(value),
  };
}

export async function getCustomerGroupForStore(
  db: CommerceDatabase,
  storeId: string,
  groupId: string
): Promise<CustomerGroupDTO> {
  const row = await getCustomerGroupRow(db, storeId, groupId);
  const counts = await loadCustomerCounts(db, storeId, [row.id]);
  return toCustomerGroupDTO(row, counts.get(row.id) ?? 0);
}

export async function createCustomerGroupForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreateCustomerGroupInput
): Promise<CustomerGroupDTO> {
  const groupId = newId(ID_PREFIX.customerGroup);

  await db.insert(customerGroup).values({
    id: groupId,
    storeId,
    name: input.name,
    metadata: input.metadata ?? null,
  });

  return await getCustomerGroupForStore(db, storeId, groupId);
}

export async function updateCustomerGroupForStore(
  db: CommerceDatabase,
  storeId: string,
  groupId: string,
  input: UpdateCustomerGroupInput
): Promise<CustomerGroupDTO> {
  const row = await getCustomerGroupRow(db, storeId, groupId);

  const set: Partial<typeof customerGroup.$inferInsert> = {};
  if (input.name !== undefined) {
    set.name = input.name;
  }
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(row.metadata, input.metadata);
  }

  if (Object.keys(set).length > 0) {
    await db
      .update(customerGroup)
      .set(set)
      .where(
        and(
          eq(customerGroup.id, groupId),
          eq(customerGroup.storeId, storeId)
        )
      );
  }

  return await getCustomerGroupForStore(db, storeId, groupId);
}

export async function deleteCustomerGroupForStore(
  db: CommerceDatabase,
  storeId: string,
  groupId: string
): Promise<string> {
  await getCustomerGroupRow(db, storeId, groupId);

  await db.batch([
    db
      .update(customerGroup)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(customerGroup.id, groupId),
          eq(customerGroup.storeId, storeId)
        )
      ),
    db
      .delete(customerGroupCustomer)
      .where(
        and(
          eq(customerGroupCustomer.customerGroupId, groupId),
          eq(customerGroupCustomer.storeId, storeId)
        )
      ),
  ]);

  return groupId;
}

async function assertCustomersBelongToStore(
  db: CommerceDatabase,
  storeId: string,
  customerIds: string[]
): Promise<void> {
  if (customerIds.length === 0) {
    return;
  }

  const found = await inChunks(customerIds, (part) =>
    db
      .select({ id: customer.id })
      .from(customer)
      .where(
        and(
          eq(customer.storeId, storeId),
          inArray(customer.id, part),
          isNull(customer.deletedAt)
        )
      )
  );

  if (found.length !== customerIds.length) {
    throw new CommerceError("not_found", "Customer not found");
  }
}

export async function updateCustomerGroupMembersForStore(
  db: CommerceDatabase,
  storeId: string,
  groupId: string,
  input: UpdateCustomerGroupMembersInput
): Promise<CustomerGroupDTO> {
  await getCustomerGroupRow(db, storeId, groupId);
  const add = input.add;
  const remove = input.remove;

  await assertCustomersBelongToStore(db, storeId, add);

  const statements: BatchItem<"sqlite">[] = [];

  if (add.length > 0) {
    for (const part of chunkIds(add)) {
      statements.push(
        db
          .insert(customerGroupCustomer)
          .values(
            part.map((customerId) => ({
              id: newId(ID_PREFIX.customerGroupCustomer),
              storeId,
              customerGroupId: groupId,
              customerId,
            }))
          )
          .onConflictDoNothing()
      );
    }
  }

  if (remove.length > 0) {
    for (const part of chunkIds(remove)) {
      statements.push(
        db
          .delete(customerGroupCustomer)
          .where(
            and(
              eq(customerGroupCustomer.storeId, storeId),
              eq(customerGroupCustomer.customerGroupId, groupId),
              inArray(customerGroupCustomer.customerId, part)
            )
          )
      );
    }
  }

  if (statements.length > 0) {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  }

  return await getCustomerGroupForStore(db, storeId, groupId);
}

/**
 * D1 allows 100 bound parameters per statement. Membership inserts bind four
 * columns per row, so 20 rows (80 parameters) stay safely under the cap.
 * Deletes using the same chunks bind one parameter per id.
 */
function chunkIds(ids: string[]): string[][] {
  const size = 20;
  const parts: string[][] = [];
  for (let index = 0; index < ids.length; index += size) {
    parts.push(ids.slice(index, index + size));
  }
  return parts;
}

export async function listCustomerGroupsForCustomerForStore(
  db: CommerceDatabase,
  storeId: string,
  customerId: string
): Promise<CustomerGroupDTO[]> {
  const rows = await db
    .select({ group: customerGroup })
    .from(customerGroup)
    .innerJoin(
      customerGroupCustomer,
      eq(customerGroup.id, customerGroupCustomer.customerGroupId)
    )
    .where(
      and(
        eq(customerGroup.storeId, storeId),
        eq(customerGroupCustomer.customerId, customerId),
        isNull(customerGroup.deletedAt)
      )
    )
    .orderBy(asc(customerGroup.name));

  const groups = rows.map((row) => row.group);
  const counts = await loadCustomerCounts(
    db,
    storeId,
    groups.map((group) => group.id)
  );
  return groups.map((group) =>
    toCustomerGroupDTO(group, counts.get(group.id) ?? 0)
  );
}

export async function listCustomerGroupCustomerIdsForStore(
  db: CommerceDatabase,
  storeId: string,
  groupId: string
): Promise<string[]> {
  await getCustomerGroupRow(db, storeId, groupId);

  const rows = await db
    .select({ customerId: customerGroupCustomer.customerId })
    .from(customerGroupCustomer)
    .innerJoin(customer, eq(customer.id, customerGroupCustomer.customerId))
    .where(
      and(
        eq(customerGroupCustomer.storeId, storeId),
        eq(customerGroupCustomer.customerGroupId, groupId),
        isNull(customer.deletedAt)
      )
    )
    .orderBy(asc(customerGroupCustomer.createdAt));

  return rows.map((row) => row.customerId);
}

/**
 * Group ids for price-rule and price-list contexts. Soft-deleted groups are
 * excluded; a customer with no groups returns an empty array.
 */
export async function getCustomerGroupIdsForCustomer(
  db: CommerceDatabase,
  storeId: string,
  customerId: string
): Promise<string[]> {
  const rows = await db
    .select({ groupId: customerGroupCustomer.customerGroupId })
    .from(customerGroupCustomer)
    .innerJoin(
      customerGroup,
      eq(customerGroup.id, customerGroupCustomer.customerGroupId)
    )
    .where(
      and(
        eq(customerGroupCustomer.storeId, storeId),
        eq(customerGroupCustomer.customerId, customerId),
        isNull(customerGroup.deletedAt)
      )
    );

  return rows.map((row) => row.groupId);
}
