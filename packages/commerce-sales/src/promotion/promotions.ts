import { CommerceError, newId, ID_PREFIX, promotion, applicationMethod, promotionRule, isUniqueViolation, toPromotionDTO, toPromotionRuleDTO, cartPromotion, cart, outboxEvent } from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { PromotionStatus, PromotionDTO, PromotionRuleDTO } from "@edgecart/contract";
import type {
  AddPromotionToCartInput,
  CreatePromotionInput,
  PromotionRuleInput,
  UpdatePromotionInput,
} from "@edgecart/api-schemas";
import { eq, exists, isNull, and, asc, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { loadPromotionChildren } from "./_shared";
import { validateBuyGetApplicationMethod } from "./buy-get";
import { getCampaignForStore } from "./campaigns";
import { getCustomerSegmentForStore } from "../customer-segment";
import {
  abortIfPreviousUpdateMissed,
  assertUpdatedAtFresh,
  nextUpdatedAt,
  rethrowUpdateCasError,
} from "../_cas";

// ---------------------------------------------------------------------------
// promotions
// ---------------------------------------------------------------------------

export async function createPromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  input: CreatePromotionInput
): Promise<PromotionDTO> {
  if (input.type === "buyget") {
    validateBuyGetApplicationMethod(input.applicationMethod);
  }

  if (input.campaignId) {
    await getCampaignForStore(db, storeId, input.campaignId);
  }

  await validatePromotionRulesForStore(db, storeId, input.rules);

  const id = newId(ID_PREFIX.promotion);
  const methodId = newId(ID_PREFIX.applicationMethod);
  const statements: BatchItem<"sqlite">[] = [
    db.insert(promotion).values({
      id,
      storeId,
      code: input.code ?? null,
      isAutomatic: input.isAutomatic,
      isTaxInclusive: input.isTaxInclusive,
      limit: input.limit ?? null,
      type: input.type,
      status: input.status,
      campaignId: input.campaignId ?? null,
      metadata: input.metadata ?? null,
    }),
    db.insert(applicationMethod).values({
      id: methodId,
      storeId,
      promotionId: id,
      type: input.applicationMethod.type,
      targetType: input.applicationMethod.targetType,
      value: input.applicationMethod.value,
      currencyCode: input.applicationMethod.currencyCode ?? null,
      maxQuantity: input.applicationMethod.maxQuantity ?? null,
      buyRulesMinQuantity:
        input.applicationMethod.buyRulesMinQuantity ?? null,
      applyToQuantity: input.applicationMethod.applyToQuantity ?? null,
      allocation: input.applicationMethod.allocation,
      targetSelectionStrategy:
        input.applicationMethod.targetSelectionStrategy ?? null,
      metadata: input.applicationMethod.metadata ?? null,
    }),
  ];

  for (const rule of input.rules) {
    statements.push(
      db.insert(promotionRule).values({
        id: newId(ID_PREFIX.promotionRule),
        storeId,
        promotionId: id,
        attribute: rule.attribute,
        operator: rule.operator,
        values: rule.values,
        metadata: rule.metadata ?? null,
      })
    );
  }

  statements.push(
    db.insert(outboxEvent).values({
      id: newId(ID_PREFIX.outboxEvent),
      storeId,
      eventType: "promotion.created",
      aggregateType: "promotion",
      aggregateId: id,
      payload: {
        id,
        code: input.code ?? null,
        status: input.status,
        is_automatic: input.isAutomatic,
        campaign_id: input.campaignId ?? null,
      },
    })
  );

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "Promotion code already exists"
      );
    }
    rethrowUpdateCasError(
      error,
      "Promotion changed concurrently; refresh and retry"
    );
  }

  return await getPromotionForStore(db, storeId, id);
}

export async function listPromotionsForStore(
  db: CommerceDatabase,
  storeId: string,
  filters: { status?: string; campaignId?: string } = {}
): Promise<PromotionDTO[]> {
  const conditions = [
    eq(promotion.storeId, storeId),
    isNull(promotion.deletedAt),
  ];
  if (filters.status) {
    conditions.push(eq(promotion.status, filters.status as PromotionStatus));
  }
  if (filters.campaignId) {
    conditions.push(eq(promotion.campaignId, filters.campaignId));
  }

  const rows = await db
    .select()
    .from(promotion)
    .where(and(...conditions))
    .orderBy(asc(promotion.createdAt));

  const [methods, rules] = await loadPromotionChildren(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  return rows.map((row) =>
    toPromotionDTO(
      row,
      methods.get(row.id) ?? null,
      rules.get(row.id) ?? []
    )
  );
}

export async function getPromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<PromotionDTO> {
  const [row] = await db
    .select()
    .from(promotion)
    .where(
      and(
        eq(promotion.id, id),
        eq(promotion.storeId, storeId),
        isNull(promotion.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Promotion not found");
  }

  const [methods, rules] = await loadPromotionChildren(db, storeId, [id]);
  return toPromotionDTO(
    row,
    methods.get(id) ?? null,
    rules.get(id) ?? []
  );
}

export async function getPromotionByCodeForStore(
  db: CommerceDatabase,
  storeId: string,
  code: string
): Promise<PromotionDTO | null> {
  const normalized = code.trim().toUpperCase();
  const [row] = await db
    .select()
    .from(promotion)
    .where(
      and(
        eq(promotion.storeId, storeId),
        eq(promotion.code, normalized),
        isNull(promotion.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    return null;
  }

  const [methods, rules] = await loadPromotionChildren(db, storeId, [row.id]);
  return toPromotionDTO(
    row,
    methods.get(row.id) ?? null,
    rules.get(row.id) ?? []
  );
}

export async function updatePromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string,
  input: UpdatePromotionInput
): Promise<PromotionDTO> {
  const existing = await getPromotionForStore(db, storeId, id);
  assertUpdatedAtFresh(
    input.updatedAt,
    existing.updatedAt,
    "Promotion changed concurrently; refresh and retry"
  );

  // The update may switch the promotion type without resending the method (or
  // resend the method for an existing buyget promotion), so validate the
  // effective type/method pair rather than only the provided fields.
  const effectiveType = input.type ?? existing.type;
  if (effectiveType === "buyget") {
    const effectiveMethod =
      input.applicationMethod ??
      (existing.applicationMethod
        ? {
            type: existing.applicationMethod.type,
            targetType: existing.applicationMethod.targetType,
            value: existing.applicationMethod.value,
            buyRulesMinQuantity:
              existing.applicationMethod.buyRulesMinQuantity,
            applyToQuantity: existing.applicationMethod.applyToQuantity,
            maxQuantity: existing.applicationMethod.maxQuantity,
            targetSelectionStrategy:
              existing.applicationMethod.targetSelectionStrategy,
          }
        : null);
    if (!effectiveMethod) {
      throw new CommerceError(
        "invalid_data",
        "buyget promotions require an application method"
      );
    }
    validateBuyGetApplicationMethod(effectiveMethod);
  }

  if (input.campaignId) {
    await getCampaignForStore(db, storeId, input.campaignId);
  }

  const statements: BatchItem<"sqlite">[] = [
    db
      .update(promotion)
      .set({
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.isAutomatic !== undefined
          ? { isAutomatic: input.isAutomatic }
          : {}),
        ...(input.isTaxInclusive !== undefined
          ? { isTaxInclusive: input.isTaxInclusive }
          : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.campaignId !== undefined
          ? { campaignId: input.campaignId }
          : {}),
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
        updatedAt: nextUpdatedAt(existing.updatedAt),
      })
      .where(
        and(
          eq(promotion.id, id),
          eq(promotion.storeId, storeId),
          eq(promotion.updatedAt, new Date(existing.updatedAt))
        )
      ),
    abortIfPreviousUpdateMissed(db),
  ];

  statements.push(
    db.insert(outboxEvent).values({
      id: newId(ID_PREFIX.outboxEvent),
      storeId,
      eventType: "promotion.updated",
      aggregateType: "promotion",
      aggregateId: id,
      payload: {
        id,
        code: input.code !== undefined ? input.code : existing.code,
        status: input.status ?? existing.status,
        is_automatic: input.isAutomatic ?? existing.isAutomatic,
        campaign_id:
          input.campaignId !== undefined
            ? input.campaignId
            : existing.campaignId,
      },
    })
  );

  if (input.applicationMethod) {
    const method =
      existing.applicationMethod &&
      (
        await db
          .select()
          .from(applicationMethod)
          .where(
            and(
              eq(applicationMethod.promotionId, id),
              eq(applicationMethod.storeId, storeId)
            )
          )
          .limit(1)
      )[0];

    if (method) {
      statements.push(
        db
          .update(applicationMethod)
          .set({
            type: input.applicationMethod.type,
            targetType: input.applicationMethod.targetType,
            value: input.applicationMethod.value,
            currencyCode: input.applicationMethod.currencyCode ?? null,
            maxQuantity: input.applicationMethod.maxQuantity ?? null,
            buyRulesMinQuantity:
              input.applicationMethod.buyRulesMinQuantity ?? null,
            applyToQuantity: input.applicationMethod.applyToQuantity ?? null,
            allocation: input.applicationMethod.allocation,
            targetSelectionStrategy:
              input.applicationMethod.targetSelectionStrategy ?? null,
            metadata: input.applicationMethod.metadata ?? null,
          })
          .where(eq(applicationMethod.id, method.id))
      );
    }
  }

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "Promotion code already exists"
      );
    }
    rethrowUpdateCasError(
      error,
      "Promotion changed concurrently; refresh and retry"
    );
  }

  return await getPromotionForStore(db, storeId, id);
}

export async function deletePromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<void> {
  await getPromotionForStore(db, storeId, id);
  await db.batch([
    db
      .update(promotion)
      .set({ deletedAt: new Date() })
      .where(and(eq(promotion.id, id), eq(promotion.storeId, storeId))),
    db.insert(outboxEvent).values({
      id: newId(ID_PREFIX.outboxEvent),
      storeId,
      eventType: "promotion.deleted",
      aggregateType: "promotion",
      aggregateId: id,
      payload: { id },
    }),
  ]);
}

export async function createPromotionRuleForStore(
  db: CommerceDatabase,
  storeId: string,
  promotionId: string,
  input: PromotionRuleInput
): Promise<PromotionRuleDTO> {
  await getPromotionForStore(db, storeId, promotionId);
  await validatePromotionRulesForStore(db, storeId, [input]);
  const id = newId(ID_PREFIX.promotionRule);

  await db.insert(promotionRule).values({
    id,
    storeId,
    promotionId,
    attribute: input.attribute,
    operator: input.operator,
    values: input.values,
    metadata: input.metadata ?? null,
  });

  const [row] = await db
    .select()
    .from(promotionRule)
    .where(eq(promotionRule.id, id))
    .limit(1);

  return toPromotionRuleDTO(row!);
}

export async function deletePromotionRuleForStore(
  db: CommerceDatabase,
  storeId: string,
  ruleId: string
): Promise<void> {
  const [row] = await db
    .select({ id: promotionRule.id })
    .from(promotionRule)
    .where(
      and(
        eq(promotionRule.id, ruleId),
        eq(promotionRule.storeId, storeId)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Promotion rule not found");
  }

  await db
    .delete(promotionRule)
    .where(
      and(
        eq(promotionRule.id, ruleId),
        eq(promotionRule.storeId, storeId)
      )
    );
}

// ---------------------------------------------------------------------------
// cart application
// ---------------------------------------------------------------------------

export async function addPromotionToCartForStore(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  input: AddPromotionToCartInput
): Promise<void> {
  const cartRow = await getCartRow(db, storeId, cartId);
  if (cartRow.completedAt) {
    throw new CommerceError("conflict", "Cart is already completed");
  }

  const promotionRow = await getPromotionByCodeForStore(
    db,
    storeId,
    input.code
  );

  if (!promotionRow) {
    throw new CommerceError("not_found", "Promotion not found");
  }
  if (promotionRow.status !== "active") {
    throw new CommerceError("not_allowed", "Promotion is not active");
  }
  if (
    promotionRow.limit !== null &&
    promotionRow.used >= promotionRow.limit
  ) {
    throw new CommerceError("conflict", "Promotion usage limit reached");
  }

  let inserted: Array<{ id: string }>;
  try {
    // The guard lives in the INSERT itself: a conversion claim or checkout
    // that closes the cart after the read above leaves this SELECT empty, so
    // no cart promotion can be attached to a closed cart.
    inserted = await db
      .insert(cartPromotion)
      .select(
        sql`select ${newId(ID_PREFIX.cartPromotion)}, ${storeId}, ${cartId}, ${promotionRow.id}, ${Date.now()}
          where exists (
            select 1 from ${cart}
            where ${cart.id} = ${cartId}
              and ${cart.storeId} = ${storeId}
              and ${cart.completedAt} is null
              and ${cart.deletedAt} is null
          )`
      )
      .returning({ id: cartPromotion.id });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return;
    }
    throw error;
  }
  if (inserted.length === 0) {
    throw new CommerceError("conflict", "Cart is already completed");
  }
}

export async function removePromotionFromCartForStore(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  promotionId: string
): Promise<void> {
  const cartRow = await getCartRow(db, storeId, cartId);
  if (cartRow.completedAt) {
    throw new CommerceError("conflict", "Cart is already completed");
  }

  const removed = await db
    .delete(cartPromotion)
    .where(
      and(
        eq(cartPromotion.storeId, storeId),
        eq(cartPromotion.cartId, cartId),
        eq(cartPromotion.promotionId, promotionId),
        // Re-check the open cart inside the delete so a conversion claim that
        // lands after the read cannot have its post-claim cart snapshot
        // outrun by this removal.
        exists(
          db
            .select({ id: cart.id })
            .from(cart)
            .where(
              and(
                eq(cart.id, cartId),
                eq(cart.storeId, storeId),
                isNull(cart.completedAt),
                isNull(cart.deletedAt)
              )
            )
        )
      )
    )
    .returning({ id: cartPromotion.id });

  // A missing link is an idempotent no-op only while the cart is still open;
  // if the cart closed after the read, the guarded delete matched nothing
  // because the conversion/checkout won the race.
  if (removed.length === 0) {
    const current = await getCartRow(db, storeId, cartId);
    if (current.completedAt) {
      throw new CommerceError("conflict", "Cart is already completed");
    }
  }
}

async function validatePromotionRulesForStore(
  db: CommerceDatabase,
  storeId: string,
  rules: readonly {
    attribute: string;
    values: (string | number)[];
  }[]
): Promise<void> {
  for (const rule of rules) {
    if (rule.attribute !== "customer.segment_id") {
      continue;
    }
    for (const value of rule.values) {
      try {
        await getCustomerSegmentForStore(db, storeId, String(value));
      } catch (error) {
        if (error instanceof CommerceError && error.type === "not_found") {
          throw new CommerceError("invalid_data", "Unknown customer segment");
        }
        throw error;
      }
    }
  }
}

async function getCartRow(
  db: CommerceDatabase,
  storeId: string,
  cartId: string
) {
  const [row] = await db
    .select()
    .from(cart)
    .where(and(eq(cart.id, cartId), eq(cart.storeId, storeId)))
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Cart not found");
  }

  return row;
}
