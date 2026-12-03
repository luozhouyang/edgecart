import {
  CommerceError,
  newId,
  ID_PREFIX,
  promotion,
  applicationMethod,
  promotionRule,
  isUniqueViolation,
  toPromotionDTO,
  expectObject,
  toPromotionRuleDTO,
  requiredString,
  cartPromotion,
  cart,
  optionalString,
  optionalBoolean,
  optionalNumber,
  optionalEnum,
  PROMOTION_TYPES,
  PROMOTION_STATUSES,
  optionalMetadata,
  APPLICATION_METHOD_TYPES,
  APPLICATION_TARGET_TYPES,
  APPLICATION_ALLOCATIONS,
  PROMOTION_RULE_OPERATORS,
  outboxEvent,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  PromotionDTO,
  PromotionStatus,
  PromotionRuleDTO,
  PromotionType,
  ApplicationMethodType,
  ApplicationTargetType,
  ApplicationAllocation,
  PromotionRuleOperator,
} from "@edgecart/commerce-core";
import { eq, isNull, and, asc } from "drizzle-orm";
import { loadPromotionChildren } from "./_shared";
import { validateBuyGetApplicationMethod } from "./buy-get";
import { getCampaignForStore } from "./campaigns";

// ---------------------------------------------------------------------------
// promotions
// ---------------------------------------------------------------------------

export async function createPromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  body: unknown
): Promise<PromotionDTO> {
  const input = parsePromotionInput(body);
  if (input.type === "buyget") {
    validateBuyGetApplicationMethod(input.applicationMethod);
  }

  if (!input.isAutomatic && !input.code) {
    throw new CommerceError(
      "invalid_data",
      "code is required unless the promotion is automatic"
    );
  }
  if (input.campaignId) {
    await getCampaignForStore(db, storeId, input.campaignId);
  }

  const id = newId(ID_PREFIX.promotion);
  const methodId = newId(ID_PREFIX.applicationMethod);
  const statements: unknown[] = [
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
    await db.batch(statements as never);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "Promotion code already exists"
      );
    }
    throw error;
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
  body: unknown
): Promise<PromotionDTO> {
  const existing = await getPromotionForStore(db, storeId, id);
  const input = parsePromotionUpdateInput(body);

  // The update may switch the promotion type without resending the method (or
  // resend the method for an existing buyget promotion), so validate the
  // effective type/method pair rather than only the provided fields.
  const effectiveType = input.type ?? existing.type;
  if (effectiveType === "buyget") {
    const effectiveMethod =
      input.applicationMethod ??
      (existing.application_method
        ? {
            type: existing.application_method.type,
            targetType: existing.application_method.target_type,
            value: existing.application_method.value,
            buyRulesMinQuantity:
              existing.application_method.buy_rules_min_quantity,
            applyToQuantity: existing.application_method.apply_to_quantity,
            maxQuantity: existing.application_method.max_quantity,
            targetSelectionStrategy:
              existing.application_method.target_selection_strategy,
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

  const statements: unknown[] = [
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
      })
      .where(
        and(eq(promotion.id, id), eq(promotion.storeId, storeId))
      ),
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
        is_automatic: input.isAutomatic ?? existing.is_automatic,
        campaign_id:
          input.campaignId !== undefined
            ? input.campaignId
            : existing.campaign_id,
      },
    })
  );

  if (input.applicationMethod) {
    const method =
      existing.application_method &&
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
    await db.batch(statements as never);
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "Promotion code already exists"
      );
    }
    throw error;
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
  ] as never);
}

export async function createPromotionRuleForStore(
  db: CommerceDatabase,
  storeId: string,
  promotionId: string,
  body: unknown
): Promise<PromotionRuleDTO> {
  await getPromotionForStore(db, storeId, promotionId);
  const rule = parseRule(expectObject(body), "body");
  const id = newId(ID_PREFIX.promotionRule);

  await db.insert(promotionRule).values({
    id,
    storeId,
    promotionId,
    attribute: rule.attribute,
    operator: rule.operator,
    values: rule.values,
    metadata: rule.metadata ?? null,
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
  body: unknown
): Promise<void> {
  const cartRow = await getCartRow(db, storeId, cartId);
  if (cartRow.completedAt) {
    throw new CommerceError("conflict", "Cart is already completed");
  }

  const input = expectObject(body);
  const code = requiredString(input, "code", { maxLength: 64 });
  const promotionRow = await getPromotionByCodeForStore(db, storeId, code);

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

  try {
    await db.insert(cartPromotion).values({
      id: newId(ID_PREFIX.cartPromotion),
      storeId,
      cartId,
      promotionId: promotionRow.id,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return;
    }
    throw error;
  }
}

export async function removePromotionFromCartForStore(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  promotionId: string
): Promise<void> {
  await getCartRow(db, storeId, cartId);
  await db
    .delete(cartPromotion)
    .where(
      and(
        eq(cartPromotion.storeId, storeId),
        eq(cartPromotion.cartId, cartId),
        eq(cartPromotion.promotionId, promotionId)
      )
    );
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

function parsePromotionInput(input: unknown): {
  code?: string;
  isAutomatic: boolean;
  isTaxInclusive: boolean;
  limit?: number;
  type: PromotionType;
  status: PromotionStatus;
  campaignId?: string;
  metadata?: Record<string, unknown>;
  applicationMethod: {
    type: ApplicationMethodType;
    targetType: ApplicationTargetType;
    value: number;
    currencyCode?: string;
    maxQuantity?: number;
    buyRulesMinQuantity?: number;
    applyToQuantity?: number;
    allocation: ApplicationAllocation;
    targetSelectionStrategy?: string;
    metadata?: Record<string, unknown>;
  };
  rules: {
    attribute: string;
    operator: PromotionRuleOperator;
    values: (string | number)[];
    metadata?: Record<string, unknown>;
  }[];
} {
  const body = expectObject(input);
  const code = optionalString(body, "code", { maxLength: 64 });
  const isAutomatic = optionalBoolean(body, "is_automatic") ?? false;
  const isTaxInclusive = optionalBoolean(body, "is_tax_inclusive") ?? false;
  const limit = optionalNumber(body, "limit");
  if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
    throw new CommerceError("invalid_data", "limit must be a positive integer");
  }
  const type = optionalEnum(body, "type", PROMOTION_TYPES) ?? "standard";
  const status = optionalEnum(body, "status", PROMOTION_STATUSES) ?? "draft";
  const campaignId = optionalString(body, "campaign_id", { maxLength: 64 });
  const metadata = optionalMetadata(body);

  if (!body.application_method) {
    throw new CommerceError(
      "invalid_data",
      "application_method is required"
    );
  }
  const applicationMethodInput = parseApplicationMethod(
    expectObject(body.application_method, "application_method")
  );

  const rules: {
    attribute: string;
    operator: PromotionRuleOperator;
    values: (string | number)[];
    metadata?: Record<string, unknown>;
  }[] = [];
  if (body.rules !== undefined) {
    if (!Array.isArray(body.rules)) {
      throw new CommerceError("invalid_data", "rules must be an array");
    }
    for (const [index, raw] of body.rules.entries()) {
      rules.push(parseRule(expectObject(raw, `rules[${index}]`), `rules[${index}]`));
    }
  }

  return {
    ...(code !== undefined ? { code: code.toUpperCase() } : {}),
    isAutomatic,
    isTaxInclusive,
    ...(limit !== undefined ? { limit } : {}),
    type,
    status,
    ...(campaignId !== undefined ? { campaignId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    applicationMethod: applicationMethodInput,
    rules,
  };
}

function parsePromotionUpdateInput(input: unknown): {
  code?: string;
  isAutomatic?: boolean;
  isTaxInclusive?: boolean;
  limit?: number | null;
  type?: PromotionType;
  status?: PromotionStatus;
  campaignId?: string | null;
  metadata?: Record<string, unknown>;
  applicationMethod?: {
    type: ApplicationMethodType;
    targetType: ApplicationTargetType;
    value: number;
    currencyCode?: string;
    maxQuantity?: number;
    buyRulesMinQuantity?: number;
    applyToQuantity?: number;
    allocation: ApplicationAllocation;
    targetSelectionStrategy?: string;
    metadata?: Record<string, unknown>;
  };
} {
  const body = expectObject(input);
  const code = optionalString(body, "code", { maxLength: 64 });
  const isAutomatic = optionalBoolean(body, "is_automatic");
  const isTaxInclusive = optionalBoolean(body, "is_tax_inclusive");
  let limit: number | null | undefined;
  if (body.limit === null) {
    limit = null;
  } else if (body.limit !== undefined) {
    const value = optionalNumber(body, "limit");
    if (value === undefined || !Number.isInteger(value) || value <= 0) {
      throw new CommerceError(
        "invalid_data",
        "limit must be a positive integer"
      );
    }
    limit = value;
  }
  const type = optionalEnum(body, "type", PROMOTION_TYPES);
  const status = optionalEnum(body, "status", PROMOTION_STATUSES);
  let campaignId: string | null | undefined;
  if (body.campaign_id === null) {
    campaignId = null;
  } else if (body.campaign_id !== undefined) {
    campaignId = optionalString(body, "campaign_id", { maxLength: 64 });
  }
  const metadata = optionalMetadata(body);

  return {
    ...(code !== undefined ? { code: code.toUpperCase() } : {}),
    ...(isAutomatic !== undefined ? { isAutomatic } : {}),
    ...(isTaxInclusive !== undefined ? { isTaxInclusive } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(campaignId !== undefined ? { campaignId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(body.application_method !== undefined
      ? {
          applicationMethod: parseApplicationMethod(
            expectObject(body.application_method, "application_method")
          ),
        }
      : {}),
  };
}

function parseApplicationMethod(body: Record<string, unknown>): {
  type: ApplicationMethodType;
  targetType: ApplicationTargetType;
  value: number;
  currencyCode?: string;
  maxQuantity?: number;
  buyRulesMinQuantity?: number;
  applyToQuantity?: number;
  allocation: ApplicationAllocation;
  targetSelectionStrategy?: string;
  metadata?: Record<string, unknown>;
} {
  const type = optionalEnum(body, "type", APPLICATION_METHOD_TYPES);
  const targetType = optionalEnum(
    body,
    "target_type",
    APPLICATION_TARGET_TYPES
  );
  const value = optionalNumber(body, "value");

  if (!type || !targetType || value === undefined) {
    throw new CommerceError(
      "invalid_data",
      "application_method requires type, target_type and value"
    );
  }
  if (type === "percentage" && (value < 0 || value > 100)) {
    throw new CommerceError(
      "invalid_data",
      "percentage value must be between 0 and 100"
    );
  }
  if (type === "fixed" && (!Number.isInteger(value) || value <= 0)) {
    throw new CommerceError(
      "invalid_data",
      "fixed value must be a positive integer in minor units"
    );
  }

  const currencyCode = optionalString(body, "currency_code", {
    maxLength: 3,
  });
  if (type === "fixed" && !currencyCode) {
    throw new CommerceError(
      "invalid_data",
      "currency_code is required for fixed promotions"
    );
  }

  const maxQuantity = parseOptionalPositiveInt(body, "max_quantity");
  const buyRulesMinQuantity = parseOptionalPositiveInt(
    body,
    "buy_rules_min_quantity"
  );
  const applyToQuantity = parseOptionalPositiveInt(body, "apply_to_quantity");
  const allocation =
    optionalEnum(body, "allocation", APPLICATION_ALLOCATIONS) ?? "each";
  const targetSelectionStrategy = optionalString(
    body,
    "target_selection_strategy",
    { maxLength: 120 }
  );
  const metadata = optionalMetadata(body);

  return {
    type,
    targetType,
    value: type === "percentage" ? Math.round(value * 10000) / 10000 : value,
    ...(currencyCode !== undefined ? { currencyCode } : {}),
    ...(maxQuantity !== undefined ? { maxQuantity } : {}),
    ...(buyRulesMinQuantity !== undefined ? { buyRulesMinQuantity } : {}),
    ...(applyToQuantity !== undefined ? { applyToQuantity } : {}),
    allocation,
    ...(targetSelectionStrategy !== undefined
      ? { targetSelectionStrategy }
      : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseRule(
  body: Record<string, unknown>,
  field: string
): {
  attribute: string;
  operator: PromotionRuleOperator;
  values: (string | number)[];
  metadata?: Record<string, unknown>;
} {
  const attribute = requiredString(body, "attribute", { maxLength: 120 });
  const operator = optionalEnum(body, "operator", PROMOTION_RULE_OPERATORS);
  if (!operator) {
    throw new CommerceError(
      "invalid_data",
      `${field}.operator must be one of: ${PROMOTION_RULE_OPERATORS.join(", ")}`
    );
  }

  const values = body.values;
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    values.some(
      (value) =>
        typeof value !== "string" && typeof value !== "number"
    )
  ) {
    throw new CommerceError(
      "invalid_data",
      `${field}.values must be a non-empty array of strings or numbers`
    );
  }

  const metadata = optionalMetadata(body);

  return {
    attribute,
    operator,
    values: values as (string | number)[],
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseOptionalPositiveInt(
  body: Record<string, unknown>,
  field: string
): number | undefined {
  const value = optionalNumber(body, field);
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isInteger(value) || value <= 0) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be a positive integer`
    );
  }
  return value;
}
