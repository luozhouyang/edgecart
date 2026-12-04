import {
  productVariantPriceSet,
  newId,
  ID_PREFIX,
  priceSet,
  isUniqueViolation,
  productVariant,
  CommerceError,
  assertCurrencyExists,
  price,
  priceRule,
  toPriceDTO,
  inChunks,
} from "@edgecart/commerce-core";
import type { CommerceDatabase, ListParams } from "@edgecart/commerce-core";
import type { PriceDTO } from "@edgecart/contract";
import type { CreatePriceInput, UpdatePriceInput } from "@edgecart/api-schemas";
import { eq, and, isNull, asc, like, count, desc, inArray } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { loadPriceRules } from "./_shared";
import { getPriceListById } from "./price-lists";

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
    ]);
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
  input: CreatePriceInput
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

  const currencyCode = await assertCurrencyExists(db, input.currencyCode);

  if (input.priceListId) {
    await getPriceListById(db, storeId, input.priceListId);
  }

  const priceSetId = await ensurePriceSetForVariant(db, storeId, variantId);
  const priceId = newId(ID_PREFIX.price);

  const statements: BatchItem<"sqlite">[] = [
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

  const [firstStatement, ...restStatements] = statements;
  await db.batch([firstStatement, ...restStatements]);

  return await getPriceById(db, storeId, priceId);
}

export async function updatePriceForStore(
  db: CommerceDatabase,
  storeId: string,
  priceId: string,
  input: UpdatePriceInput
): Promise<PriceDTO> {
  await getPriceById(db, storeId, priceId);

  const set: Partial<typeof price.$inferInsert> = {};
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

  const statements: BatchItem<"sqlite">[] = [];

  if (Object.keys(set).length > 0) {
    statements.push(
      db
        .update(price)
        .set(set)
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
    const [firstStatement, ...restStatements] = statements;
    await db.batch([firstStatement, ...restStatements]);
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
  ]);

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
