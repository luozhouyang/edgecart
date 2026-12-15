import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  like,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  CommerceError,
  ID_PREFIX,
  customer,
  customerAddress,
  customerSegment,
  customerStats,
  inChunks,
  isUniqueViolation,
  newId,
  toCustomerDTO,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  CustomerAddressRow,
  ListParams,
  SegmentRules,
} from "@edgecart/commerce-core";
import type {
  CreateCustomerSegmentRequest,
  CustomerSegmentDTO,
  CustomerSegmentMembersResult,
  CustomerSegmentPreviewDTO,
  UpdateCustomerSegmentRequest,
} from "@edgecart/contract";
import {
  compileSegmentRules,
  customerStatsJoinCondition,
  validateSegmentRules,
} from "./customer-segment/sql";

export {
  SEGMENT_RULE_FIELDS,
  SEGMENT_RULE_MAX_CONDITIONS,
  SEGMENT_RULE_MAX_DEPTH,
  SEGMENT_RULE_MAX_IN_VALUES,
  SEGMENT_RULE_OPERATORS,
  compileSegmentRules,
  customerStatsJoinCondition,
  validateSegmentRules,
} from "./customer-segment/sql";

type CustomerSegmentRow = typeof customerSegment.$inferSelect;

export interface ListCustomerSegmentMembersParams {
  limit?: number;
  offset?: number;
}

export interface CustomerSegmentListResult {
  customerSegments: CustomerSegmentDTO[];
  count: number;
}

const DEFAULT_MEMBERS_LIMIT = 20;
const MAX_MEMBERS_LIMIT = 100;
const MAX_SEGMENT_NAME_LENGTH = 120;
const MAX_SEGMENT_DESCRIPTION_LENGTH = 2000;

export async function createCustomerSegmentForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreateCustomerSegmentRequest
): Promise<CustomerSegmentDTO> {
  const name = normalizeSegmentName(input.name);
  const description = normalizeSegmentDescription(input.description);
  validateSegmentRules(input.rules);

  const id = newId(ID_PREFIX.customerSegment);
  // The unique index is partial (deleted_at IS NULL), so a soft-deleted name
  // is automatically available again. A plain insert plus unique-violation
  // mapping is correct; no upsert target predicate is needed.
  try {
    await db.insert(customerSegment).values({
      id,
      storeId,
      name,
      description,
      rules: input.rules as SegmentRules,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "A customer segment with this name already exists"
      );
    }
    throw error;
  }

  return await getCustomerSegmentForStore(db, storeId, id);
}

export async function updateCustomerSegmentForStore(
  db: CommerceDatabase,
  storeId: string,
  segmentId: string,
  input: UpdateCustomerSegmentRequest
): Promise<CustomerSegmentDTO> {
  await getCustomerSegmentRow(db, storeId, segmentId);

  const set: Partial<typeof customerSegment.$inferInsert> = {};
  if (input.name !== undefined) {
    set.name = normalizeSegmentName(input.name);
  }
  if (input.description !== undefined) {
    set.description = normalizeSegmentDescription(input.description);
  }
  if (input.rules !== undefined) {
    validateSegmentRules(input.rules);
    set.rules = input.rules as SegmentRules;
  }

  if (Object.keys(set).length > 0) {
    try {
      await db
        .update(customerSegment)
        .set(set)
        .where(
          and(
            eq(customerSegment.id, segmentId),
            eq(customerSegment.storeId, storeId)
          )
        );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CommerceError(
          "duplicate_error",
          "A customer segment with this name already exists"
        );
      }
      throw error;
    }
  }

  return await getCustomerSegmentForStore(db, storeId, segmentId);
}

export async function deleteCustomerSegmentForStore(
  db: CommerceDatabase,
  storeId: string,
  segmentId: string
): Promise<string> {
  await getCustomerSegmentRow(db, storeId, segmentId);

  await db
    .update(customerSegment)
    .set({ deletedAt: new Date() })
    .where(
      and(
        eq(customerSegment.id, segmentId),
        eq(customerSegment.storeId, storeId)
      )
    );

  return segmentId;
}

export async function listCustomerSegmentsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: { q?: string } = {}
): Promise<CustomerSegmentListResult> {
  const conditions: SQL[] = [
    eq(customerSegment.storeId, storeId),
    isNull(customerSegment.deletedAt),
  ];
  if (params.q || filters.q) {
    conditions.push(like(customerSegment.name, `%${params.q ?? filters.q}%`));
  }

  const where = and(...conditions);
  const [{ value }] = await db
    .select({ value: count() })
    .from(customerSegment)
    .where(where);

  const orderColumn =
    params.order?.field === "name"
      ? customerSegment.name
      : params.order?.field === "updated_at"
        ? customerSegment.updatedAt
        : customerSegment.createdAt;
  const direction =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(customerSegment)
    .where(where)
    .orderBy(direction, desc(customerSegment.id))
    .limit(params.limit)
    .offset(params.offset);

  return {
    customerSegments: rows.map(toCustomerSegmentDTO),
    count: Number(value),
  };
}

export async function listCustomerSegmentsForCustomerForStore(
  db: CommerceDatabase,
  storeId: string,
  customerId: string
): Promise<CustomerSegmentDTO[]> {
  const [customerRow] = await db
    .select({ id: customer.id })
    .from(customer)
    .where(
      and(
        eq(customer.storeId, storeId),
        eq(customer.id, customerId),
        isNull(customer.deletedAt)
      )
    )
    .limit(1);
  if (!customerRow) {
    throw new CommerceError("not_found", "Customer not found");
  }

  const rows = await db
    .select()
    .from(customerSegment)
    .where(
      and(
        eq(customerSegment.storeId, storeId),
        isNull(customerSegment.deletedAt)
      )
    )
    .orderBy(asc(customerSegment.name), asc(customerSegment.id));

  const matched: CustomerSegmentDTO[] = [];
  for (const row of rows) {
    const condition = compileSegmentRules(storeId, row.rules);
    const [match] = await db
      .select({ id: customer.id })
      .from(customer)
      .leftJoin(customerStats, customerStatsJoinCondition)
      .where(
        and(
          eq(customer.storeId, storeId),
          eq(customer.id, customerId),
          isNull(customer.deletedAt),
          condition
        )
      )
      .limit(1);
    if (match) {
      matched.push(toCustomerSegmentDTO(row));
    }
  }
  return matched;
}

export async function getCustomerSegmentForStore(
  db: CommerceDatabase,
  storeId: string,
  segmentId: string
): Promise<CustomerSegmentDTO> {
  return toCustomerSegmentDTO(
    await getCustomerSegmentRow(db, storeId, segmentId)
  );
}

/**
 * Counts the customers matching the supplied rule tree.
 *
 * The statistics left join is mandatory: without it, rules on
 * customer.orders_count or customer.total_spent would not resolve.
 */
export async function previewCustomerSegmentForStore(
  db: CommerceDatabase,
  storeId: string,
  rules: SegmentRules
): Promise<CustomerSegmentPreviewDTO> {
  // compileSegmentRules already constrains customer.store_id, so adding a
  // second store predicate would only duplicate a bound parameter.
  const condition = compileSegmentRules(storeId, rules);
  const where = and(isNull(customer.deletedAt), condition);
  const [[row], sampleRows] = await Promise.all([
    db
      .select({ value: count() })
      .from(customer)
      .leftJoin(customerStats, customerStatsJoinCondition)
      .where(where),
    db
      .select({
        id: customer.id,
        email: customer.email,
        firstName: customer.firstName,
        lastName: customer.lastName,
      })
      .from(customer)
      .leftJoin(customerStats, customerStatsJoinCondition)
      .where(where)
      .orderBy(desc(customer.createdAt), desc(customer.id))
      .limit(10),
  ]);

  return {
    count: Number(row?.value ?? 0),
    sample: sampleRows.map((sample) => ({
      id: sample.id,
      email: sample.email ?? null,
      firstName: sample.firstName ?? null,
      lastName: sample.lastName ?? null,
    })),
  };
}

/**
 * Lists segment members newest first. Returns at most 100 rows per page so
 * the endpoint cannot be used to dump a whole customer table in one query.
 */
export async function listCustomerSegmentMembersForStore(
  db: CommerceDatabase,
  storeId: string,
  segmentId: string,
  params: ListCustomerSegmentMembersParams = {}
): Promise<CustomerSegmentMembersResult> {
  const limit = normalizeMembersLimit(params.limit);
  const offset = normalizeMembersOffset(params.offset);
  const segment = await getCustomerSegmentRow(db, storeId, segmentId);
  const condition = compileSegmentRules(storeId, segment.rules);
  const where = and(isNull(customer.deletedAt), condition);

  const [countRow] = await db
    .select({ value: count() })
    .from(customer)
    .leftJoin(customerStats, customerStatsJoinCondition)
    .where(where);

  const rows = await db
    .select(getTableColumns(customer))
    .from(customer)
    .leftJoin(customerStats, customerStatsJoinCondition)
    .where(where)
    .orderBy(desc(customer.createdAt), desc(customer.id))
    .limit(limit)
    .offset(offset);

  const addresses = await loadAddresses(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  return {
    customers: rows.map((row) =>
      toCustomerDTO(row, addresses.get(row.id) ?? [])
    ),
    count: Number(countRow?.value ?? 0),
    limit,
    offset,
  };
}

/**
 * Boolean predicate for pricing and promotion evaluation. The segment is
 * read once; a missing, deleted or cross-store segment throws `not_found`
 * rather than returning false, so callers fail closed for every operator
 * (including ne/nin) instead of treating a missing segment as a non-match.
 * Invalid stored rules also throw.
 */
export async function customerMatchesSegmentForStore(
  db: CommerceDatabase,
  storeId: string,
  segmentId: string,
  customerId: string
): Promise<boolean> {
  const [segment] = await db
    .select({ rules: customerSegment.rules })
    .from(customerSegment)
    .where(
      and(
        eq(customerSegment.id, segmentId),
        eq(customerSegment.storeId, storeId),
        isNull(customerSegment.deletedAt)
      )
    )
    .limit(1);

  if (!segment) {
    throw new CommerceError("not_found", "Customer segment not found");
  }

  const condition = compileSegmentRules(storeId, segment.rules);
  const [row] = await db
    .select({ id: customer.id })
    .from(customer)
    .leftJoin(customerStats, customerStatsJoinCondition)
    .where(
      and(eq(customer.id, customerId), isNull(customer.deletedAt), condition)
    )
    .limit(1);

  return Boolean(row);
}

async function getCustomerSegmentRow(
  db: CommerceDatabase,
  storeId: string,
  segmentId: string
): Promise<CustomerSegmentRow> {
  const [row] = await db
    .select()
    .from(customerSegment)
    .where(
      and(
        eq(customerSegment.id, segmentId),
        eq(customerSegment.storeId, storeId),
        isNull(customerSegment.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Customer segment not found");
  }

  return row;
}

function toCustomerSegmentDTO(row: CustomerSegmentRow): CustomerSegmentDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    rules: row.rules as CustomerSegmentDTO["rules"],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function normalizeSegmentName(value: unknown): string {
  if (typeof value !== "string") {
    throw new CommerceError("invalid_data", "Segment name must be a string");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_SEGMENT_NAME_LENGTH) {
    throw new CommerceError(
      "invalid_data",
      `Segment name must be 1 to ${MAX_SEGMENT_NAME_LENGTH} characters`
    );
  }
  return trimmed;
}

function normalizeSegmentDescription(
  value: string | null | undefined
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new CommerceError(
      "invalid_data",
      "Segment description must be a string"
    );
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_SEGMENT_DESCRIPTION_LENGTH) {
    throw new CommerceError(
      "invalid_data",
      `Segment description must be at most ${MAX_SEGMENT_DESCRIPTION_LENGTH} characters`
    );
  }
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeMembersLimit(value: number | undefined): number {
  if (value === undefined) {
    return DEFAULT_MEMBERS_LIMIT;
  }
  if (!Number.isInteger(value) || value < 1 || value > MAX_MEMBERS_LIMIT) {
    throw new CommerceError(
      "invalid_data",
      `limit must be between 1 and ${MAX_MEMBERS_LIMIT}`
    );
  }
  return value;
}

function normalizeMembersOffset(value: number | undefined): number {
  if (value === undefined) {
    return 0;
  }
  if (!Number.isInteger(value) || value < 0) {
    throw new CommerceError("invalid_data", "offset must be >= 0");
  }
  return value;
}

async function loadAddresses(
  db: CommerceDatabase,
  storeId: string,
  customerIds: string[]
): Promise<Map<string, CustomerAddressRow[]>> {
  const result = new Map<string, CustomerAddressRow[]>();
  if (customerIds.length === 0) {
    return result;
  }

  const rows = await inChunks(customerIds, (part) =>
    db
      .select()
      .from(customerAddress)
      .where(
        and(
          eq(customerAddress.storeId, storeId),
          inArray(customerAddress.customerId, part),
          isNull(customerAddress.deletedAt)
        )
      )
      .orderBy(asc(customerAddress.createdAt))
  );

  for (const row of rows) {
    const list = result.get(row.customerId) ?? [];
    list.push(row);
    result.set(row.customerId, list);
  }

  return result;
}
