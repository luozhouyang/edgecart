import {
  CommerceError,
  newId,
  ID_PREFIX,
  promotion,
  applicationMethod,
  promotionRule,
  isUniqueViolation,
  toPromotionDTO,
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
  Metadata,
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
import type { BatchItem } from "drizzle-orm/batch";
import { loadPromotionChildren } from "./_shared";
import { validateBuyGetApplicationMethod } from "./buy-get";
import { getCampaignForStore } from "./campaigns";
import { assertRequestObject } from "../_request";

// ---------------------------------------------------------------------------
// promotions
// ---------------------------------------------------------------------------

export async function createPromotionForStore(
  db: CommerceDatabase,
  storeId: string,
  body: CreatePromotionRequest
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
  body: UpdatePromotionRequest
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
  ]);
}

export async function createPromotionRuleForStore(
  db: CommerceDatabase,
  storeId: string,
  promotionId: string,
  body: PromotionRuleRequest
): Promise<PromotionRuleDTO> {
  await getPromotionForStore(db, storeId, promotionId);
  const rule = parseRule(body, "body");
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
  body: AddPromotionToCartRequest
): Promise<void> {
  const cartRow = await getCartRow(db, storeId, cartId);
  if (cartRow.completedAt) {
    throw new CommerceError("conflict", "Cart is already completed");
  }

  assertRequestObject(body);
  const code = requiredString(body, "code", { maxLength: 64 });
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

/** Raw application method payload; untrusted, so every field is optional. */
export interface ApplicationMethodRequest {
  type?: ApplicationMethodType;
  target_type?: ApplicationTargetType;
  value?: number;
  currency_code?: string;
  max_quantity?: number;
  buy_rules_min_quantity?: number;
  apply_to_quantity?: number;
  allocation?: ApplicationAllocation;
  target_selection_strategy?: string;
  metadata?: Metadata;
}

/** Raw promotion rule payload; untrusted, so every field is optional. */
export interface PromotionRuleRequest {
  attribute?: string;
  operator?: PromotionRuleOperator;
  values?: (string | number)[];
  metadata?: Metadata;
}

/** Raw promotion create payload; untrusted, so every field is optional. */
export interface CreatePromotionRequest {
  code?: string;
  is_automatic?: boolean;
  is_tax_inclusive?: boolean;
  limit?: number;
  type?: PromotionType;
  status?: PromotionStatus;
  campaign_id?: string;
  metadata?: Metadata;
  application_method?: ApplicationMethodRequest;
  rules?: PromotionRuleRequest[];
}

/** Raw promotion update payload; untrusted, so every field is optional. */
export interface UpdatePromotionRequest {
  code?: string;
  is_automatic?: boolean;
  is_tax_inclusive?: boolean;
  limit?: number | null;
  type?: PromotionType;
  status?: PromotionStatus;
  campaign_id?: string | null;
  metadata?: Metadata;
  application_method?: ApplicationMethodRequest;
}

/** Raw add-promotion-to-cart payload; untrusted, so the field is optional. */
export interface AddPromotionToCartRequest {
  code?: string;
}

interface ParsedApplicationMethod {
  type: ApplicationMethodType;
  targetType: ApplicationTargetType;
  value: number;
  currencyCode?: string;
  maxQuantity?: number;
  buyRulesMinQuantity?: number;
  applyToQuantity?: number;
  allocation: ApplicationAllocation;
  targetSelectionStrategy?: string;
  metadata?: Metadata;
}

interface ParsedPromotionRule {
  attribute: string;
  operator: PromotionRuleOperator;
  values: (string | number)[];
  metadata?: Metadata;
}

interface CreatePromotionInput {
  code?: string;
  isAutomatic: boolean;
  isTaxInclusive: boolean;
  limit?: number;
  type: PromotionType;
  status: PromotionStatus;
  campaignId?: string;
  metadata?: Metadata;
  applicationMethod: ParsedApplicationMethod;
  rules: ParsedPromotionRule[];
}

interface UpdatePromotionInput {
  code?: string;
  isAutomatic?: boolean;
  isTaxInclusive?: boolean;
  limit?: number | null;
  type?: PromotionType;
  status?: PromotionStatus;
  campaignId?: string | null;
  metadata?: Metadata;
  applicationMethod?: ParsedApplicationMethod;
}

function parsePromotionInput(input: CreatePromotionRequest): CreatePromotionInput {
  assertRequestObject(input);
  const code = optionalString(input, "code", { maxLength: 64 });
  const isAutomatic = optionalBoolean(input, "is_automatic") ?? false;
  const isTaxInclusive = optionalBoolean(input, "is_tax_inclusive") ?? false;
  const limit = optionalNumber(input, "limit");
  if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
    throw new CommerceError("invalid_data", "limit must be a positive integer");
  }
  const type = optionalEnum(input, "type", PROMOTION_TYPES) ?? "standard";
  const status = optionalEnum(input, "status", PROMOTION_STATUSES) ?? "draft";
  const campaignId = optionalString(input, "campaign_id", { maxLength: 64 });
  const metadata = optionalMetadata(input, "metadata");

  if (!input.application_method) {
    throw new CommerceError(
      "invalid_data",
      "application_method is required"
    );
  }
  const applicationMethodInput = parseApplicationMethod(
    input.application_method
  );

  const rules: ParsedPromotionRule[] = [];
  if (input.rules !== undefined) {
    if (!Array.isArray(input.rules)) {
      throw new CommerceError("invalid_data", "rules must be an array");
    }
    for (const [index, raw] of input.rules.entries()) {
      rules.push(parseRule(raw, `rules[${index}]`));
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

function parsePromotionUpdateInput(
  input: UpdatePromotionRequest
): UpdatePromotionInput {
  assertRequestObject(input);
  const code = optionalString(input, "code", { maxLength: 64 });
  const isAutomatic = optionalBoolean(input, "is_automatic");
  const isTaxInclusive = optionalBoolean(input, "is_tax_inclusive");
  let limit: number | null | undefined;
  if (input.limit === null) {
    limit = null;
  } else if (input.limit !== undefined) {
    const value = optionalNumber(input, "limit");
    if (value === undefined || !Number.isInteger(value) || value <= 0) {
      throw new CommerceError(
        "invalid_data",
        "limit must be a positive integer"
      );
    }
    limit = value;
  }
  const type = optionalEnum(input, "type", PROMOTION_TYPES);
  const status = optionalEnum(input, "status", PROMOTION_STATUSES);
  let campaignId: string | null | undefined;
  if (input.campaign_id === null) {
    campaignId = null;
  } else if (input.campaign_id !== undefined) {
    campaignId = optionalString(input, "campaign_id", { maxLength: 64 });
  }
  const metadata = optionalMetadata(input, "metadata");

  return {
    ...(code !== undefined ? { code: code.toUpperCase() } : {}),
    ...(isAutomatic !== undefined ? { isAutomatic } : {}),
    ...(isTaxInclusive !== undefined ? { isTaxInclusive } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(campaignId !== undefined ? { campaignId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    ...(input.application_method !== undefined
      ? {
          applicationMethod: parseApplicationMethod(
            input.application_method
          ),
        }
      : {}),
  };
}

function parseApplicationMethod(
  input: ApplicationMethodRequest
): ParsedApplicationMethod {
  assertRequestObject(input, "application_method");
  const type = optionalEnum(input, "type", APPLICATION_METHOD_TYPES);
  const targetType = optionalEnum(
    input,
    "target_type",
    APPLICATION_TARGET_TYPES
  );
  const value = optionalNumber(input, "value");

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

  const currencyCode = optionalString(input, "currency_code", {
    maxLength: 3,
  });
  if (type === "fixed" && !currencyCode) {
    throw new CommerceError(
      "invalid_data",
      "currency_code is required for fixed promotions"
    );
  }

  const maxQuantity = parseOptionalPositiveInt(input, "max_quantity");
  const buyRulesMinQuantity = parseOptionalPositiveInt(
    input,
    "buy_rules_min_quantity"
  );
  const applyToQuantity = parseOptionalPositiveInt(input, "apply_to_quantity");
  const allocation =
    optionalEnum(input, "allocation", APPLICATION_ALLOCATIONS) ?? "each";
  const targetSelectionStrategy = optionalString(
    input,
    "target_selection_strategy",
    { maxLength: 120 }
  );
  const metadata = optionalMetadata(input, "metadata");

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
  input: PromotionRuleRequest,
  field: string
): ParsedPromotionRule {
  assertRequestObject(input, field);
  const attribute = requiredString(input, "attribute", { maxLength: 120 });
  const operator = optionalEnum(input, "operator", PROMOTION_RULE_OPERATORS);
  if (!operator) {
    throw new CommerceError(
      "invalid_data",
      `${field}.operator must be one of: ${PROMOTION_RULE_OPERATORS.join(", ")}`
    );
  }

  const values = input.values;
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

  const metadata = optionalMetadata(input, "metadata");

  return {
    attribute,
    operator,
    values,
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseOptionalPositiveInt<T extends object, K extends keyof T & string>(
  input: T,
  field: K
): number | undefined {
  const value = optionalNumber(input, field);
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
