import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  like,
  ne,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { inChunks } from "../common/chunks";
import { CommerceError, isUniqueViolation } from "../common/errors";
import { ID_PREFIX, newId } from "../common/id";
import { mergeMetadata, type Metadata } from "../common/metadata";
import type { ListParams } from "../common/pagination";
import {
  expectObject,
  optionalEnum,
  optionalMetadata,
  optionalString,
  requiredString,
} from "../common/validation";
import type { CommerceDatabase } from "../db";
import {
  toPriceDTO,
  toPriceListDTO,
  type PriceDTO,
  type PriceListDTO,
  type PriceListRuleRow,
  type PriceRow,
  type PriceRuleRow,
} from "../dto/pricing";
import { productVariant } from "../schema/catalog";
import {
  PRICE_LIST_STATUSES,
  PRICE_LIST_TYPES,
  PRICE_RULE_OPERATORS,
  price,
  priceList,
  priceListRule,
  priceRule,
  priceSet,
  productVariantPriceSet,
  type PriceListStatus,
  type PriceListType,
  type PriceRuleOperator,
} from "../schema/pricing";
import { assertCurrencyExists } from "./currency";

export interface PriceListListResult {
  priceLists: PriceListDTO[];
  count: number;
}

export interface PriceListFilters {
  status?: PriceListStatus;
  type?: PriceListType;
}

export interface PriceListResult {
  prices: PriceDTO[];
  count: number;
}

// ---------------------------------------------------------------------------
// Price sets and prices
// ---------------------------------------------------------------------------

/**
 * One variant owns at most one price set. Creates the set lazily.
 */
export async function ensurePriceSetForVariant(
  db: CommerceDatabase,
  storeId: string,
  variantId: string
): Promise<string> {
  const [existing] = await db
    .select({ priceSetId: productVariantPriceSet.priceSetId })
    .from(productVariantPriceSet)
    .where(eq(productVariantPriceSet.variantId, variantId))
    .limit(1);

  if (existing) {
    return existing.priceSetId;
  }

  const priceSetId = newId(ID_PREFIX.priceSet);

  try {
    await db.batch([
      db.insert(priceSet).values({ id: priceSetId, storeId }),
      db
        .insert(productVariantPriceSet)
        .values({ variantId, priceSetId }),
    ] as never);
    return priceSetId;
  } catch (error) {
    if (isUniqueViolation(error)) {
      const [link] = await db
        .select({ priceSetId: productVariantPriceSet.priceSetId })
        .from(productVariantPriceSet)
        .where(eq(productVariantPriceSet.variantId, variantId))
        .limit(1);
      if (link) {
        return link.priceSetId;
      }
    }
    throw error;
  }
}

export async function addPriceForVariant(
  db: CommerceDatabase,
  storeId: string,
  productId: string,
  variantId: string,
  body: unknown
): Promise<PriceDTO> {
  const [variant] = await db
    .select({ id: productVariant.id })
    .from(productVariant)
    .where(
      and(
        eq(productVariant.id, variantId),
        eq(productVariant.storeId, storeId),
        eq(productVariant.productId, productId),
        isNull(productVariant.deletedAt)
      )
    )
    .limit(1);

  if (!variant) {
    throw new CommerceError("not_found", "Variant not found");
  }

  const input = parseCreatePriceInput(body);
  const currencyCode = await assertCurrencyExists(db, input.currencyCode);

  if (input.priceListId) {
    await getPriceListById(db, storeId, input.priceListId);
  }

  const priceSetId = await ensurePriceSetForVariant(db, storeId, variantId);
  const priceId = newId(ID_PREFIX.price);

  const statements: unknown[] = [
    db.insert(price).values({
      id: priceId,
      storeId,
      priceSetId,
      priceListId: input.priceListId ?? null,
      title: input.title ?? null,
      currencyCode,
      amount: input.amount,
      minQuantity: input.minQuantity ?? null,
      maxQuantity: input.maxQuantity ?? null,
      rulesCount: input.rules.length,
    }),
  ];

  for (const rule of input.rules) {
    statements.push(
      db.insert(priceRule).values({
        id: newId(ID_PREFIX.priceRule),
        storeId,
        priceId,
        attribute: rule.attribute,
        value: rule.value,
        operator: rule.operator,
        priority: rule.priority,
      })
    );
  }

  await db.batch(statements as never);

  return await getPriceById(db, storeId, priceId);
}

export async function updatePriceForStore(
  db: CommerceDatabase,
  storeId: string,
  priceId: string,
  body: unknown
): Promise<PriceDTO> {
  await getPriceById(db, storeId, priceId);
  const input = parseUpdatePriceInput(body);

  const set: Record<string, unknown> = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.minQuantity !== undefined) set.minQuantity = input.minQuantity;
  if (input.maxQuantity !== undefined) set.maxQuantity = input.maxQuantity;
  if (input.priceListId !== undefined) {
    if (input.priceListId) {
      await getPriceListById(db, storeId, input.priceListId);
    }
    set.priceListId = input.priceListId;
  }
  if (input.currencyCode !== undefined) {
    set.currencyCode = await assertCurrencyExists(db, input.currencyCode);
  }
  if (input.amount !== undefined) set.amount = input.amount;

  const statements: unknown[] = [];

  if (Object.keys(set).length > 0) {
    statements.push(
      db
        .update(price)
        .set(set as never)
        .where(and(eq(price.id, priceId), eq(price.storeId, storeId)))
    );
  }

  if (input.rules !== undefined) {
    statements.push(
      db.delete(priceRule).where(eq(priceRule.priceId, priceId))
    );

    for (const rule of input.rules) {
      statements.push(
        db.insert(priceRule).values({
          id: newId(ID_PREFIX.priceRule),
          storeId,
          priceId,
          attribute: rule.attribute,
          value: rule.value,
          operator: rule.operator,
          priority: rule.priority,
        })
      );
    }

    statements.push(
      db
        .update(price)
        .set({ rulesCount: input.rules.length })
        .where(and(eq(price.id, priceId), eq(price.storeId, storeId)))
    );
  }

  if (statements.length > 0) {
    await db.batch(statements as never);
  }

  return await getPriceById(db, storeId, priceId);
}

export async function deletePriceForStore(
  db: CommerceDatabase,
  storeId: string,
  priceId: string
): Promise<string> {
  await getPriceById(db, storeId, priceId);
  const now = new Date();

  await db.batch([
    db
      .update(priceRule)
      .set({ deletedAt: now })
      .where(and(eq(priceRule.priceId, priceId), isNull(priceRule.deletedAt))),
    db
      .update(price)
      .set({ deletedAt: now })
      .where(and(eq(price.id, priceId), eq(price.storeId, storeId))),
  ] as never);

  return priceId;
}

export async function getPriceById(
  db: CommerceDatabase,
  storeId: string,
  priceId: string
): Promise<PriceDTO> {
  const [row] = await db
    .select()
    .from(price)
    .where(
      and(
        eq(price.id, priceId),
        eq(price.storeId, storeId),
        isNull(price.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Price not found");
  }

  const rules = await db
    .select()
    .from(priceRule)
    .where(
      and(
        eq(priceRule.priceId, priceId),
        eq(priceRule.storeId, storeId),
        isNull(priceRule.deletedAt)
      )
    )
    .orderBy(asc(priceRule.priority));

  return toPriceDTO(row, rules);
}

export async function listPricesForStore(
  db: CommerceDatabase,
  storeId: string,
  params: ListParams,
  filters: {
    priceListId?: string;
    priceSetId?: string;
    currencyCode?: string;
  } = {}
): Promise<PriceListResult> {
  const conditions: SQL[] = [
    eq(price.storeId, storeId),
    isNull(price.deletedAt),
  ];

  if (params.q) {
    conditions.push(like(price.title, `%${params.q}%`));
  }
  if (filters.priceListId) {
    conditions.push(eq(price.priceListId, filters.priceListId));
  }
  if (filters.priceSetId) {
    conditions.push(eq(price.priceSetId, filters.priceSetId));
  }
  if (filters.currencyCode) {
    conditions.push(eq(price.currencyCode, filters.currencyCode.toLowerCase()));
  }

  const where = and(...conditions);

  const [{ value }] = await db
    .select({ value: count() })
    .from(price)
    .where(where);

  const orderColumn =
    params.order?.field === "amount"
      ? price.amount
      : params.order?.field === "updated_at"
        ? price.updatedAt
        : price.createdAt;
  const orderDirection =
    params.order?.direction === "asc" ? asc(orderColumn) : desc(orderColumn);

  const rows = await db
    .select()
    .from(price)
    .where(where)
    .orderBy(orderDirection)
    .limit(params.limit)
    .offset(params.offset);

  const rules = await loadPriceRules(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  return {
    prices: rows.map((row) =>
      toPriceDTO(row, rules.get(row.id) ?? [])
    ),
    count: Number(value),
  };
}

/**
 * Batch helper used by the catalog DTO loader.
 */
export async function loadPricesForVariantIds(
  db: CommerceDatabase,
  storeId: string,
  variantIds: string[]
): Promise<Map<string, PriceDTO[]>> {
  const result = new Map<string, PriceDTO[]>();
  if (variantIds.length === 0) {
    return result;
  }

  const links = await inChunks(variantIds, (part) =>
    db
      .select()
      .from(productVariantPriceSet)
      .where(inArray(productVariantPriceSet.variantId, part))
  );

  if (links.length === 0) {
    return result;
  }

  const priceSetIds = Array.from(
    new Set(links.map((link) => link.priceSetId))
  );
  const priceRows = await inChunks(priceSetIds, (part) =>
    db
      .select()
      .from(price)
      .where(
        and(
          eq(price.storeId, storeId),
          inArray(price.priceSetId, part),
          isNull(price.deletedAt)
        )
      )
      .orderBy(asc(price.createdAt))
  );

  const rules = await loadPriceRules(
    db,
    storeId,
    priceRows.map((row) => row.id)
  );

  const bySet = new Map<string, PriceDTO[]>();
  for (const row of priceRows) {
    const list = bySet.get(row.priceSetId) ?? [];
    list.push(toPriceDTO(row, rules.get(row.id) ?? []));
    bySet.set(row.priceSetId, list);
  }

  for (const link of links) {
    result.set(link.variantId, bySet.get(link.priceSetId) ?? []);
  }

  return result;
}

export interface ResolvedVariantPrice {
  amount: number;
  originalAmount: number;
  currencyCode: string;
  priceListId: string | null;
  priceListType: string | null;
}

/**
 * Resolve the price a cart should snapshot for a variant.
 *
 * Phase 1 intentionally does not evaluate price rules / price-list rules:
 * prices with `rules_count > 0` are skipped until a customer/region context
 * exists. Active overrides win over sale/base prices.
 */
export async function resolvePriceForVariant(
  db: CommerceDatabase,
  storeId: string,
  variantId: string,
  currencyCode: string,
  quantity: number,
  at: Date = new Date()
): Promise<ResolvedVariantPrice | null> {
  const [link] = await db
    .select({ priceSetId: productVariantPriceSet.priceSetId })
    .from(productVariantPriceSet)
    .where(eq(productVariantPriceSet.variantId, variantId))
    .limit(1);

  if (!link) {
    return null;
  }

  const rows = await db
    .select()
    .from(price)
    .where(
      and(
        eq(price.storeId, storeId),
        eq(price.priceSetId, link.priceSetId),
        eq(price.currencyCode, currencyCode.toLowerCase()),
        isNull(price.deletedAt)
      )
    )
    .orderBy(asc(price.amount));

  if (rows.length === 0) {
    return null;
  }

  const listIds = Array.from(
    new Set(
      rows
        .map((row) => row.priceListId)
        .filter((id): id is string => Boolean(id))
    )
  );

  const activeLists = new Map<string, string>();
  if (listIds.length > 0) {
    const lists = await inChunks(listIds, (part) =>
      db
        .select()
        .from(priceList)
        .where(
          and(
            eq(priceList.storeId, storeId),
            inArray(priceList.id, part),
            eq(priceList.status, "active"),
            isNull(priceList.deletedAt)
          )
        )
    );

    for (const list of lists) {
      if (list.startsAt && list.startsAt > at) continue;
      if (list.endsAt && list.endsAt < at) continue;
      activeLists.set(list.id, list.type);
    }
  }

  return choosePrice(rows, activeLists, quantity);
}

/**
 * Batch variant used by the storefront product list; one query per relation
 * table instead of one per variant.
 */
export async function resolvePricesForVariantIds(
  db: CommerceDatabase,
  storeId: string,
  variantIds: string[],
  currencyCode: string,
  quantity: number,
  at: Date = new Date()
): Promise<Map<string, ResolvedVariantPrice>> {
  const result = new Map<string, ResolvedVariantPrice>();
  if (variantIds.length === 0) {
    return result;
  }

  const links = await inChunks(variantIds, (part) =>
    db
      .select()
      .from(productVariantPriceSet)
      .where(inArray(productVariantPriceSet.variantId, part))
  );

  if (links.length === 0) {
    return result;
  }

  const setIds = Array.from(new Set(links.map((link) => link.priceSetId)));
  const rows = await inChunks(setIds, (part) =>
    db
      .select()
      .from(price)
      .where(
        and(
          eq(price.storeId, storeId),
          inArray(price.priceSetId, part),
          eq(price.currencyCode, currencyCode.toLowerCase()),
          isNull(price.deletedAt)
        )
      )
      .orderBy(asc(price.amount))
  );

  if (rows.length === 0) {
    return result;
  }

  const listIds = Array.from(
    new Set(
      rows
        .map((row) => row.priceListId)
        .filter((id): id is string => Boolean(id))
    )
  );

  const activeLists = new Map<string, string>();
  if (listIds.length > 0) {
    const lists = await inChunks(listIds, (part) =>
      db
        .select()
        .from(priceList)
        .where(
          and(
            eq(priceList.storeId, storeId),
            inArray(priceList.id, part),
            eq(priceList.status, "active"),
            isNull(priceList.deletedAt)
          )
        )
    );

    for (const list of lists) {
      if (list.startsAt && list.startsAt > at) continue;
      if (list.endsAt && list.endsAt < at) continue;
      activeLists.set(list.id, list.type);
    }
  }

  const chosenBySet = new Map<string, ResolvedVariantPrice>();
  for (const setId of setIds) {
    const chosen = choosePrice(
      rows.filter((row) => row.priceSetId === setId),
      activeLists,
      quantity
    );
    if (chosen) {
      chosenBySet.set(setId, chosen);
    }
  }

  for (const link of links) {
    const chosen = chosenBySet.get(link.priceSetId);
    if (chosen) {
      result.set(link.variantId, chosen);
    }
  }

  return result;
}

function choosePrice(
  rows: PriceRow[],
  activeLists: Map<string, string>,
  quantity: number
): ResolvedVariantPrice | null {
  const applicable = rows.filter((row) => {
    if (row.rulesCount > 0) {
      return false;
    }
    if (row.priceListId && !activeLists.has(row.priceListId)) {
      return false;
    }
    if (row.minQuantity !== null && quantity < row.minQuantity) {
      return false;
    }
    if (row.maxQuantity !== null && quantity > row.maxQuantity) {
      return false;
    }
    return true;
  });

  if (applicable.length === 0) {
    return null;
  }

  const overrides = applicable.filter(
    (row) =>
      row.priceListId && activeLists.get(row.priceListId) === "override"
  );
  const pool = overrides.length > 0 ? overrides : applicable;
  const chosen = pool.reduce((lowest, row) =>
    row.amount < lowest.amount ? row : lowest
  );

  const basePool = applicable.filter((row) => !row.priceListId);
  const originalAmount = basePool.length
    ? basePool.reduce((lowest, row) =>
        row.amount < lowest.amount ? row : lowest
      ).amount
    : chosen.amount;

  return {
    amount: chosen.amount,
    originalAmount,
    currencyCode: chosen.currencyCode,
    priceListId: chosen.priceListId ?? null,
    priceListType: chosen.priceListId
      ? activeLists.get(chosen.priceListId) ?? null
      : null,
  };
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

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

async function loadPriceRules(
  db: CommerceDatabase,
  storeId: string,
  priceIds: string[]
): Promise<Map<string, PriceRuleRow[]>> {
  const result = new Map<string, PriceRuleRow[]>();
  if (priceIds.length === 0) {
    return result;
  }

  const rows = await inChunks(priceIds, (part) =>
    db
      .select()
      .from(priceRule)
      .where(
        and(
          eq(priceRule.storeId, storeId),
          inArray(priceRule.priceId, part),
          isNull(priceRule.deletedAt)
        )
      )
      .orderBy(asc(priceRule.priority))
  );

  for (const row of rows) {
    const list = result.get(row.priceId) ?? [];
    list.push(row);
    result.set(row.priceId, list);
  }

  return result;
}

async function loadPriceListRules(
  db: CommerceDatabase,
  storeId: string,
  priceListIds: string[]
): Promise<Map<string, PriceListRuleRow[]>> {
  const result = new Map<string, PriceListRuleRow[]>();
  if (priceListIds.length === 0) {
    return result;
  }

  const rows = await inChunks(priceListIds, (part) =>
    db
      .select()
      .from(priceListRule)
      .where(
        and(
          eq(priceListRule.storeId, storeId),
          inArray(priceListRule.priceListId, part)
        )
      )
  );

  for (const row of rows) {
    const list = result.get(row.priceListId) ?? [];
    list.push(row);
    result.set(row.priceListId, list);
  }

  return result;
}

interface ParsedRule {
  attribute: string;
  value: string;
  operator: PriceRuleOperator;
  priority: number;
}

interface ParsedPriceListRule {
  attribute: string;
  value: string[];
}

interface CreatePriceInput {
  currencyCode: string;
  amount: number;
  title?: string;
  priceListId?: string;
  minQuantity?: number;
  maxQuantity?: number;
  rules: ParsedRule[];
}

interface UpdatePriceInput {
  currencyCode?: string;
  amount?: number;
  title?: string | null;
  priceListId?: string | null;
  minQuantity?: number | null;
  maxQuantity?: number | null;
  rules?: ParsedRule[];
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

function parseCreatePriceInput(input: unknown): CreatePriceInput {
  const body = expectObject(input);
  const currencyCode = requiredString(body, "currency_code", {
    maxLength: 3,
  }).toLowerCase();
  const amount = parseAmount(body, "amount", true) as number;
  const title = optionalString(body, "title", { maxLength: 200 });
  const priceListId = optionalString(body, "price_list_id", {
    maxLength: 64,
  });
  const minQuantity = parseOptionalInteger(body, "min_quantity");
  const maxQuantity = parseOptionalInteger(body, "max_quantity");
  assertQuantityRange(minQuantity, maxQuantity);
  const rules = parsePriceRules(body.rules);

  return {
    currencyCode,
    amount,
    ...(title !== undefined ? { title } : {}),
    ...(priceListId !== undefined ? { priceListId } : {}),
    ...(minQuantity !== undefined ? { minQuantity } : {}),
    ...(maxQuantity !== undefined ? { maxQuantity } : {}),
    rules,
  };
}

function parseUpdatePriceInput(input: unknown): UpdatePriceInput {
  const body = expectObject(input);
  const result: UpdatePriceInput = {};

  const currencyCode = optionalString(body, "currency_code", { maxLength: 3 });
  if (currencyCode !== undefined) result.currencyCode = currencyCode.toLowerCase();

  if (body.amount !== undefined) {
    result.amount = parseAmount(body, "amount", true) as number;
  }

  if (body.title !== undefined) {
    result.title =
      body.title === null || body.title === ""
        ? null
        : (optionalString(body, "title", { maxLength: 200 }) ?? null);
  }

  if (body.price_list_id !== undefined) {
    result.priceListId =
      body.price_list_id === null || body.price_list_id === ""
        ? null
        : (optionalString(body, "price_list_id", { maxLength: 64 }) ?? null);
  }

  if (body.min_quantity !== undefined) {
    result.minQuantity = parseOptionalInteger(body, "min_quantity") ?? null;
  }
  if (body.max_quantity !== undefined) {
    result.maxQuantity = parseOptionalInteger(body, "max_quantity") ?? null;
  }

  if (body.rules !== undefined) {
    result.rules = parsePriceRules(body.rules);
  }

  return result;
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

function parsePriceRules(value: unknown): ParsedRule[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new CommerceError("invalid_data", "rules must be an array");
  }

  return value.map((item, index) => {
    const rule = expectObject(item, `rules[${index}]`);
    const operator =
      optionalEnum(rule, "operator", PRICE_RULE_OPERATORS) ?? "eq";
    const priority = parseOptionalInteger(rule, "priority") ?? 0;

    return {
      attribute: requiredString(rule, "attribute", { maxLength: 100 }),
      value: requiredString(rule, "value", { maxLength: 200 }),
      operator,
      priority,
    };
  });
}

function parsePriceListRules(value: unknown): ParsedPriceListRule[] {
  if (value === undefined || value === null) {
    return [];
  }

  if (Array.isArray(value)) {
    return value.map((item, index) => {
      const rule = expectObject(item, `rules[${index}]`);
      const raw = rule.value;
      const values = Array.isArray(raw)
        ? raw.map((entry, entryIndex) => {
            if (typeof entry !== "string" || entry.trim() === "") {
              throw new CommerceError(
                "invalid_data",
                `rules[${index}].value[${entryIndex}] must be a non-empty string`
              );
            }
            return entry.trim();
          })
        : [requiredString(rule, "value", { maxLength: 200 })];

      return {
        attribute: requiredString(rule, "attribute", { maxLength: 100 }),
        value: values,
      };
    });
  }

  const object = expectObject(value, "rules");
  return Object.entries(object).map(([attribute, raw]) => {
    if (typeof raw === "string") {
      return { attribute, value: [raw] };
    }
    if (
      !Array.isArray(raw) ||
      raw.some((item) => typeof item !== "string")
    ) {
      throw new CommerceError(
        "invalid_data",
        `rules.${attribute} must be a string or an array of strings`
      );
    }
    return { attribute, value: raw as string[] };
  });
}

function parseAmount(
  body: Record<string, unknown>,
  field: string,
  required: boolean
): number | undefined {
  const value = body[field];
  if (value === undefined || value === null) {
    if (required) {
      throw new CommerceError(
        "invalid_data",
        `${field} is required and must be an integer in minor units`
      );
    }
    return undefined;
  }
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    !Number.isSafeInteger(value)
  ) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be a non-negative integer in minor units`
    );
  }
  return value;
}

function parseOptionalInteger(
  body: Record<string, unknown>,
  field: string
): number | undefined {
  const value = body[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be a non-negative integer`
    );
  }
  return value;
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

function assertQuantityRange(
  minQuantity: number | undefined,
  maxQuantity: number | undefined
): void {
  if (
    minQuantity !== undefined &&
    maxQuantity !== undefined &&
    maxQuantity < minQuantity
  ) {
    throw new CommerceError(
      "invalid_data",
      "max_quantity must be greater than or equal to min_quantity"
    );
  }
}
