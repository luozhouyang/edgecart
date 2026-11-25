import { and, asc, count, desc, eq, inArray, isNull, like } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { inChunks } from "../common/chunks";
import { CommerceError } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import { mergeMetadata } from "../common/metadata";
import type { ListParams } from "../common/pagination";
import {
  expectObject,
  optionalMetadata,
  optionalString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import {
  toCustomerGroupDTO,
  type CustomerGroupDTO,
  type CustomerGroupRow,
} from "../dto/customer";
import { customer, customerGroup, customerGroupCustomer } from "../schema/customer";

export interface CustomerGroupListResult {
  customerGroups: CustomerGroupDTO[];
  count: number;
}

function parseGroupName(input: Record<string, unknown>): string {
  const name = optionalString(input, "name", { maxLength: 120 });
  if (name === undefined || !name.trim()) {
    throw new CommerceError("invalid_data", "name is required");
  }
  return name;
}

function parseCustomerIds(
  value: unknown,
  field: string
): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new CommerceError("invalid_data", `${field} must be an array`);
  }
  if (value.length > 200) {
    throw new CommerceError(
      "invalid_data",
      `${field} cannot contain more than 200 ids`
    );
  }

  const ids = value.map((entry) => {
    if (typeof entry !== "string" || entry.length === 0) {
      throw new CommerceError(
        "invalid_data",
        `${field} must contain non-empty strings`
      );
    }
    return entry;
  });

  return Array.from(new Set(ids));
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
  body: unknown
): Promise<CustomerGroupDTO> {
  const input = expectObject(body);
  const groupId = newId(ID_PREFIX.customerGroup);

  await db.insert(customerGroup).values({
    id: groupId,
    storeId,
    name: parseGroupName(input),
    metadata: optionalMetadata(input) ?? null,
  });

  return await getCustomerGroupForStore(db, storeId, groupId);
}

export async function updateCustomerGroupForStore(
  db: CommerceDatabase,
  storeId: string,
  groupId: string,
  body: unknown
): Promise<CustomerGroupDTO> {
  const row = await getCustomerGroupRow(db, storeId, groupId);
  const input = expectObject(body);

  const set: Record<string, unknown> = {};
  if (input.name !== undefined) {
    set.name = parseGroupName(input);
  }
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(row.metadata, optionalMetadata(input) ?? null);
  }

  if (Object.keys(set).length > 0) {
    await db
      .update(customerGroup)
      .set(set as never)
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
  ] as never);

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
  body: unknown
): Promise<CustomerGroupDTO> {
  await getCustomerGroupRow(db, storeId, groupId);
  const input = expectObject(body);
  const add = parseCustomerIds(input.add, "add");
  const remove = parseCustomerIds(input.remove, "remove");

  await assertCustomersBelongToStore(db, storeId, add);

  const statements: unknown[] = [];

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
    await db.batch(statements as never);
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
