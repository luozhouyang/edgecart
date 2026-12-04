import { priceList, toPriceListDTO, CommerceError, priceListRule, newId, ID_PREFIX, isUniqueViolation, mergeMetadata } from "@edgecart/commerce-core";
import type { CommerceDatabase, ListParams } from "@edgecart/commerce-core";
import type { PriceListDTO, PriceListStatus, PriceListType } from "@edgecart/contract";
import type { CreatePriceListInput, UpdatePriceListInput } from "@edgecart/api-schemas";
import { eq, isNull, like, and, count, asc, desc, ne } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { loadPriceListRules } from "./_shared";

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
  input: CreatePriceListInput
): Promise<PriceListDTO> {
  const priceListId = newId(ID_PREFIX.priceList);

  try {
    const statements: BatchItem<"sqlite">[] = [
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

    const [firstStatement, ...restStatements] = statements;
    await db.batch([firstStatement, ...restStatements]);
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
  input: UpdatePriceListInput
): Promise<PriceListDTO> {
  const current = await getPriceListById(db, storeId, priceListId);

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

  const set: Partial<typeof priceList.$inferInsert> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.description !== undefined) set.description = input.description;
  if (input.status !== undefined) set.status = input.status;
  if (input.type !== undefined) set.type = input.type;
  if (input.startsAt !== undefined) set.startsAt = input.startsAt;
  if (input.endsAt !== undefined) set.endsAt = input.endsAt;
  if (input.metadata !== undefined) {
    set.metadata = mergeMetadata(current.metadata, input.metadata);
  }

  const statements: BatchItem<"sqlite">[] = [];

  if (Object.keys(set).length > 0) {
    statements.push(
      db
        .update(priceList)
        .set(set)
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
      const [firstStatement, ...restStatements] = statements;
      await db.batch([firstStatement, ...restStatements]);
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
