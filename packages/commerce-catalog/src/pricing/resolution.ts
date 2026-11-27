import {
  productVariantPriceSet,
  price,
  inChunks,
  priceList,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import { eq, and, isNull, asc, inArray } from "drizzle-orm";
import { loadPriceRules, loadPriceListRules } from "./_shared";
import { evaluatePriceRules, evaluatePriceListRules } from "./rules";
import type { PriceRuleEvaluationContext, PriceRuleInput } from "./rules";

export interface ResolvedVariantPrice {
  amount: number;
  originalAmount: number;
  currencyCode: string;
  priceListId: string | null;
  priceListType: string | null;
}

/**
 * Context used to evaluate `price_rule` and `price_list_rule` rows.
 *
 * `quantity` overrides the positional quantity argument when present, so
 * callers that already track a line quantity (cart lines, storefront context)
 * only need to pass it once.
 *
 * Customer groups are not modelled by this store yet: callers may pass
 * `customerGroupIds` when they have them, but cart and storefront flows leave
 * it undefined, which makes `customer.groups.id` rules fail closed.
 */
export interface PriceContext {
  regionId?: string | null;
  customerId?: string | null;
  customerGroupIds?: string[];
  quantity?: number;
}

export interface ResolvePriceOptions {
  at?: Date;
  context?: PriceContext;
}

function buildRuleEvaluationContext(
  currencyCode: string,
  context?: PriceContext
): PriceRuleEvaluationContext {
  return {
    regionId: context?.regionId ?? null,
    customerId: context?.customerId ?? null,
    customerGroupIds: context?.customerGroupIds ?? [],
    currencyCode: currencyCode.toLowerCase(),
  };
}

/**
 * Resolve the price a cart should snapshot for a variant.
 *
 * Prices with `rules_count > 0` participate when every stored `price_rule`
 * matches the supplied context; they are ineligible when any rule fails, when
 * the context a rule needs is missing, or when the rules cannot be loaded.
 * Price lists activate on status/date and on all `price_list_rule` rows.
 * Active overrides win over sale/base prices; otherwise the cheapest
 * applicable price wins.
 *
 * Callers that pass no context (for example order edits) only see prices
 * without region/customer-scoped rules.
 */
export async function resolvePriceForVariant(
  db: CommerceDatabase,
  storeId: string,
  variantId: string,
  currencyCode: string,
  quantity: number,
  options: ResolvePriceOptions = {}
): Promise<ResolvedVariantPrice | null> {
  const at = options.at ?? new Date();
  const effectiveQuantity = options.context?.quantity ?? quantity;
  const evaluationContext = buildRuleEvaluationContext(
    currencyCode,
    options.context
  );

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

  const activeLists = await loadActivePriceListTypes(
    db,
    storeId,
    listIds,
    at,
    evaluationContext
  );

  const rulesByPrice = await loadPriceRules(
    db,
    storeId,
    rows.filter((row) => row.rulesCount > 0).map((row) => row.id)
  );

  return choosePrice(
    rows,
    activeLists,
    effectiveQuantity,
    rulesByPrice,
    evaluationContext
  );
}

/**
 * Batch variant used by the storefront product list; one query per relation
 * table (chunked at D1's parameter limit) instead of one per variant.
 */
export async function resolvePricesForVariantIds(
  db: CommerceDatabase,
  storeId: string,
  variantIds: string[],
  currencyCode: string,
  quantity: number,
  options: ResolvePriceOptions = {}
): Promise<Map<string, ResolvedVariantPrice>> {
  const result = new Map<string, ResolvedVariantPrice>();
  if (variantIds.length === 0) {
    return result;
  }

  const at = options.at ?? new Date();
  const effectiveQuantity = options.context?.quantity ?? quantity;
  const evaluationContext = buildRuleEvaluationContext(
    currencyCode,
    options.context
  );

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

  const activeLists = await loadActivePriceListTypes(
    db,
    storeId,
    listIds,
    at,
    evaluationContext
  );

  const rulesByPrice = await loadPriceRules(
    db,
    storeId,
    rows.filter((row) => row.rulesCount > 0).map((row) => row.id)
  );

  const chosenBySet = new Map<string, ResolvedVariantPrice>();
  for (const setId of setIds) {
    const chosen = choosePrice(
      rows.filter((row) => row.priceSetId === setId),
      activeLists,
      effectiveQuantity,
      rulesByPrice,
      evaluationContext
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

/**
 * Structural subset of a price row needed to pick a price. Exported so the
 * selection logic can be exercised without D1.
 */
export interface PriceCandidate {
  id: string;
  amount: number;
  currencyCode: string;
  priceListId: string | null;
  minQuantity: number | null;
  maxQuantity: number | null;
  rulesCount: number;
}

export function choosePrice(
  rows: readonly PriceCandidate[],
  activeLists: ReadonlyMap<string, string>,
  quantity: number,
  rulesByPrice: ReadonlyMap<string, readonly PriceRuleInput[]> = new Map(),
  context: PriceRuleEvaluationContext = {}
): ResolvedVariantPrice | null {
  const applicable = rows.filter((row) => {
    if (row.rulesCount > 0) {
      const rules = rulesByPrice.get(row.id) ?? [];
      // rules_count promises rules: if none loaded, fail closed.
      if (rules.length === 0 || !evaluatePriceRules(rules, context)) {
        return false;
      }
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

  const priceListType = chosen.priceListId
    ? activeLists.get(chosen.priceListId) ?? null
    : null;

  const basePool = applicable.filter((row) => !row.priceListId);
  // An override replaces the price outright, so the original amount is the
  // override itself. Only sale/base prices show a crossed-out list price.
  const originalAmount =
    priceListType === "override"
      ? chosen.amount
      : basePool.length
        ? basePool.reduce((lowest, row) =>
            row.amount < lowest.amount ? row : lowest
          ).amount
        : chosen.amount;

  return {
    amount: chosen.amount,
    originalAmount,
    currencyCode: chosen.currencyCode,
    priceListId: chosen.priceListId ?? null,
    priceListType,
  };
}

/**
 * Date-window check for a price list. The window is inclusive at the start
 * and exclusive at the end, matching promotion campaigns: a list is active at
 * `startsAt` and no longer active at `endsAt`.
 */
export function isPriceListActiveAt(
  list: { startsAt: Date | null; endsAt: Date | null },
  at: Date
): boolean {
  if (list.startsAt && list.startsAt > at) return false;
  if (list.endsAt && list.endsAt <= at) return false;
  return true;
}

/**
 * Loads active price lists in chunked queries and applies rule matching.
 * Lists with `rules_count > 0` whose rules could not be loaded fail closed.
 */
async function loadActivePriceListTypes(
  db: CommerceDatabase,
  storeId: string,
  priceListIds: string[],
  at: Date,
  context: PriceRuleEvaluationContext
): Promise<Map<string, string>> {
  const active = new Map<string, string>();
  if (priceListIds.length === 0) {
    return active;
  }

  const lists = await inChunks(priceListIds, (part) =>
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

  if (lists.length === 0) {
    return active;
  }

  const rulesByList = await loadPriceListRules(
    db,
    storeId,
    lists.map((list) => list.id)
  );

  for (const list of lists) {
    if (!isPriceListActiveAt(list, at)) continue;

    const rules = rulesByList.get(list.id) ?? [];
    // rules_count promises rules: if none loaded, fail closed.
    if (list.rulesCount > 0 && rules.length === 0) continue;
    if (!evaluatePriceListRules(rules, context)) continue;

    active.set(list.id, list.type);
  }

  return active;
}
