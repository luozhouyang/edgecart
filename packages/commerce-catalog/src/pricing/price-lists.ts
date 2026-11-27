import {
  priceList,
  toPriceListDTO,
  CommerceError,
  priceListRule,
  newId,
  ID_PREFIX,
  isUniqueViolation,
  mergeMetadata,
  expectObject,
  requiredString,
  optionalString,
  optionalEnum,
  PRICE_LIST_STATUSES,
  PRICE_LIST_TYPES,
  optionalMetadata,
} from "@edgecart/commerce-core";
import type {
  PriceListDTO,
  PriceListStatus,
  PriceListType,
  CommerceDatabase,
  ListParams,
  Metadata,
} from "@edgecart/commerce-core";
import { eq, isNull, like, and, count, asc, desc, ne } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { loadPriceListRules } from "./_shared";
import type { ParsedPriceListRule } from "./_shared";
import { parsePriceListRules } from "./rules";

export interface PriceListListResult {
  priceLists: PriceListDTO[];
  count: number;
}

export interface PriceListFilters {
  status?: PriceListStatus;
  type?: PriceListType;
}

// ---------------------------------------------------------------------------
// Price lists
// ---------------------------------------------------------------------------

export async function listPriceListsForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: PriceListFilters = {}
): Promise<PriceListListResult> {
  const conditions: SQL[] = [
    eq(priceList.storeId, storeId),
    isNull(priceList.deletedAt),
  ];

  if (params.q) {
    conditions.push(like(priceList.title, `%${params.q}%`));
  }
  if (filters.status) {
    conditions.push(eq(priceList.status, filters.status));
  }
  if (filters.type) {
    conditions.push(eq(priceList.type, filters.type));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(priceList)
    .where(where);

  const orderColumn =
    params.order?.field === "title"
      ? priceList.title
      : params.order?.field === "updated_at"
        ? priceList.updatedAt
        : priceList.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(priceList)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const rules = await loadPriceListRules(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  return {
    priceLists: rows.map((row) =>
      toPriceListDTO(row, rules.get(row.id) ?? [])
    ),
    count: Number(value),
  };
}

export async function getPriceListById(
  db: CommerceDatabase,
  storeId: string,
  priceListId: string
): Promise<PriceListDTO> {
  const [row] = await db
    .select()
    .from(priceList)
    .where(
      and(
        eq(priceList.id, priceListId),
        eq(priceList.storeId, storeId),
        isNull(priceList.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Price list not found");
  }

  const rules = await db
    .select()
    .from(priceListRule)
    .where(eq(priceListRule.priceListId, priceListId));

  return toPriceListDTO(row, rules);
}

export async function createPriceListForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<PriceListDTO> {
  const input = parseCreatePriceListInput(body);
  const priceListId = newId(ID_PREFIX.priceList);

  try {
    const statements: unknown[] = [
      db.insert(priceList).values({
        id: priceListId,
        storeId,
        title: input.title,
        description: input.description ?? null,
        status: input.status,
        type: input.type,
        startsAt: input.startsAt ?? null,
        endsAt: input.endsAt ?? null,
        rulesCount: input.rules.length,
        metadata: input.metadata ?? null,
      }),
    ];

    for (const rule of input.rules) {
      statements.push(
        db.insert(priceListRule).values({
          id: newId(ID_PREFIX.priceListRule),
          storeId,
          priceListId,
          attribute: rule.attribute,
          value: JSON.stringify(rule.value),
        })
      );
    }

    await db.batch(statements as never);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        `A price list titled "${input.title}" already exists`
      );
    }
    throw error;
  }

  return await getPriceListById(db, storeId, priceListId);
}

export async function updatePriceListForStore(
  db: CommerceDatabase,
  storeId: string,
  priceListId: string,
  body: unknown
): Promise<PriceListDTO> {
  const current = await getPriceListById(db, storeId, priceListId);
  const input = parseUpdatePriceListInput(body);

  if (input.title && input.title !== current.title) {
    const [existing] = await db
      .select({ id: priceList.id })
      .from(priceList)
      .where(
        and(
          eq(priceList.storeId, storeId),
          eq(priceList.title, input.title),
          ne(priceList.id, priceListId),
          isNull(priceList.deletedAt)
        )
      )
      .limit(1);

    if (existing) {
      throw new CommerceError(
        "duplicate_error",
        `A price list titled "${input.title}" already exists`
      );
    }
  }

  const set: Record<string, unknown> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.description !== undefined) set.description = input.description;
  if (input.status !== undefined) set.status = input.status;
  if (input.type !== undefined) set.type = input.type;
  if (input.startsAt !== undefined) set.startsAt = input.startsAt;
  if (input.endsAt !== undefined) set.endsAt = input.endsAt;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  const statements: unknown[] = [];

  if (Object.keys(set).length > 0) {
    statements.push(
      db
        .update(priceList)
        .set(set as never)
        .where(
          and(
            eq(priceList.id, priceListId),
            eq(priceList.storeId, storeId)
          )
        )
    );
  }

  if (input.rules !== undefined) {
    statements.push(
      db
        .delete(priceListRule)
        .where(eq(priceListRule.priceListId, priceListId))
    );

    for (const rule of input.rules) {
      statements.push(
        db.insert(priceListRule).values({
          id: newId(ID_PREFIX.priceListRule),
          storeId,
          priceListId,
          attribute: rule.attribute,
          value: JSON.stringify(rule.value),
        })
      );
    }

    statements.push(
      db
        .update(priceList)
        .set({ rulesCount: input.rules.length })
        .where(
          and(
            eq(priceList.id, priceListId),
            eq(priceList.storeId, storeId)
          )
        )
    );
  }

  if (statements.length > 0) {
    try {
      await db.batch(statements as never);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CommerceError(
          "duplicate_error",
          `A price list titled "${input.title}" already exists`
        );
      }
      throw error;
    }
  }

  return await getPriceListById(db, storeId, priceListId);
}

export async function deletePriceListForStore(
  db: CommerceDatabase,
  storeId: string,
  priceListId: string
): Promise<string> {
  await getPriceListById(db, storeId, priceListId);

  await db
    .update(priceList)
    .set({ deletedAt: new Date() })
    .where(
      and(eq(priceList.id, priceListId), eq(priceList.storeId, storeId))
    );

  return priceListId;
}

interface CreatePriceListInput {
  title: string;
  description?: string;
  status: PriceListStatus;
  type: PriceListType;
  startsAt?: Date;
  endsAt?: Date;
  metadata?: Metadata;
  rules: ParsedPriceListRule[];
}

interface UpdatePriceListInput {
  title?: string;
  description?: string | null;
  status?: PriceListStatus;
  type?: PriceListType;
  startsAt?: Date | null;
  endsAt?: Date | null;
  metadata?: Metadata;
  rules?: ParsedPriceListRule[];
}

function parseCreatePriceListInput(input: unknown): CreatePriceListInput {
  const body = expectObject(input);
  const title = requiredString(body, "title", { maxLength: 200 });
  const description = optionalString(body, "description");
  const status =
    optionalEnum(body, "status", PRICE_LIST_STATUSES) ?? "draft";
  const type = optionalEnum(body, "type", PRICE_LIST_TYPES) ?? "sale";
  const startsAt = parseOptionalDate(body, "starts_at");
  const endsAt = parseOptionalDate(body, "ends_at");
  const metadata = optionalMetadata(body);
  const rules = parsePriceListRules(body.rules);

  return {
    title,
    ...(description !== undefined ? { description } : {}),
    status,
    type,
    ...(startsAt !== undefined ? { startsAt } : {}),
    ...(endsAt !== undefined ? { endsAt } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    rules,
  };
}

function parseUpdatePriceListInput(input: unknown): UpdatePriceListInput {
  const body = expectObject(input);
  const result: UpdatePriceListInput = {};

  const title = optionalString(body, "title", { maxLength: 200 });
  if (title !== undefined) {
    if (title === "") {
      throw new CommerceError(
        "invalid_data",
        "title must be a non-empty string"
      );
    }
    result.title = title;
  }

  if (body.description !== undefined) {
    result.description =
      body.description === null || body.description === ""
        ? null
        : (optionalString(body, "description") ?? null);
  }

  const status = optionalEnum(body, "status", PRICE_LIST_STATUSES);
  if (status !== undefined) result.status = status;

  const type = optionalEnum(body, "type", PRICE_LIST_TYPES);
  if (type !== undefined) result.type = type;

  if (body.starts_at !== undefined) {
    result.startsAt =
      body.starts_at === null || body.starts_at === ""
        ? null
        : (parseOptionalDate(body, "starts_at") ?? null);
  }
  if (body.ends_at !== undefined) {
    result.endsAt =
      body.ends_at === null || body.ends_at === ""
        ? null
        : (parseOptionalDate(body, "ends_at") ?? null);
  }

  if (body.metadata !== undefined) {
    const metadata = optionalMetadata(body);
    if (metadata !== undefined) result.metadata = metadata;
  }

  if (body.rules !== undefined) {
    result.rules = parsePriceListRules(body.rules);
  }

  return result;
}

function parseOptionalDate(
  body: Record<string, unknown>,
  field: string
): Date | undefined {
  const value = optionalString(body, field, { maxLength: 40 });
  if (value === undefined) {
    return undefined;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be a valid ISO date`
    );
  }
  return date;
}
