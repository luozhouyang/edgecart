import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  inChunks,
  CommerceError,
  isUniqueViolation,
  ID_PREFIX,
  newId,
  optionalBoolean,
  optionalMetadata,
  optionalString,
  requiredString,
  optionalEnum,
  toTaxRateDTO,
  toTaxRateRuleDTO,
  toTaxRegionDTO,
  TAX_RATE_RULE_REFERENCES,
  taxRate,
  taxRateRule,
  taxRegion,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  Metadata,
  TaxRateDTO,
  TaxRateRuleDTO,
  TaxRegionDTO,
  TaxRateRow,
  TaxRateRuleRow,
  TaxRateRuleReference,
} from "@edgecart/commerce-core";
import { assertRequestObject } from "./_request";

export interface ComputedTaxLine {
  id: string;
  description: string;
  code: string | null;
  /** Percentage, e.g. 8.25 means 8.25%. */
  rate: number;
  provider_id: string;
  tax_rate_id: string;
}

export interface TaxableItem {
  id: string;
  productId: string | null;
  productTypeId: string | null;
  variantId: string | null;
}

export interface TaxableShippingMethod {
  id: string;
  shippingOptionId: string | null;
}

export interface CartTaxLines {
  items: Map<string, ComputedTaxLine[]>;
  shippingMethods: Map<string, ComputedTaxLine[]>;
}

export interface CartTaxCalculationOptions {
  /**
   * Mirrors `region.automatic_taxes`. When false, no rates are applied
   * automatically; callers can still attach explicit/manual tax lines.
   */
  automaticTaxes?: boolean;
}

/** Raw tax region create payload; untrusted, so every field is optional. */
export interface CreateTaxRegionRequest {
  country_code?: string;
  province_code?: string;
  provider_id?: string;
  metadata?: Metadata;
}

/** Raw tax rate create payload; untrusted, so every field is optional. */
export interface CreateTaxRateRequest {
  tax_region_id?: string;
  rate?: number;
  name?: string;
  code?: string;
  is_default?: boolean;
  is_combinable?: boolean;
  metadata?: Metadata;
}

/** Raw tax rate rule create payload; untrusted, so every field is optional. */
export interface CreateTaxRateRuleRequest {
  tax_rate_id?: string;
  reference?: TaxRateRuleReference;
  reference_id?: string;
  metadata?: Metadata;
}

// ---------------------------------------------------------------------------
// tax regions
// ---------------------------------------------------------------------------

export async function createTaxRegionForStore(
  db: CommerceDatabase,
  storeId: string,
  body: CreateTaxRegionRequest,
  actorId?: string
): Promise<TaxRegionDTO> {
  const input = parseTaxRegionInput(body);
  const id = newId(ID_PREFIX.taxRegion);

  try {
    await db.insert(taxRegion).values({
      id,
      storeId,
      countryCode: input.countryCode,
      provinceCode: input.provinceCode ?? null,
      providerId: input.providerId ?? "system",
      createdBy: actorId ?? null,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "Tax region already exists for this country/province"
      );
    }
    throw error;
  }

  return await getTaxRegionForStore(db, storeId, id);
}

export async function listTaxRegionsForStore(
  db: CommerceDatabase,
  storeId: string,
  filters: { countryCode?: string } = {}
): Promise<TaxRegionDTO[]> {
  const conditions = [
    eq(taxRegion.storeId, storeId),
    isNull(taxRegion.deletedAt),
  ];
  if (filters.countryCode) {
    conditions.push(eq(taxRegion.countryCode, filters.countryCode.toLowerCase()));
  }

  const rows = await db
    .select()
    .from(taxRegion)
    .where(and(...conditions))
    .orderBy(asc(taxRegion.createdAt));

  const rates = await loadRatesForRegions(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  return rows.map((row) =>
    toTaxRegionDTO(row, rates.get(row.id) ?? [])
  );
}

export async function getTaxRegionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<TaxRegionDTO> {
  const row = await getTaxRegionRow(db, storeId, id);
  const rates = await loadRatesForRegions(db, storeId, [id]);
  return toTaxRegionDTO(row, rates.get(id) ?? []);
}

export async function deleteTaxRegionForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<void> {
  await getTaxRegionRow(db, storeId, id);
  await db
    .update(taxRegion)
    .set({ deletedAt: new Date() })
    .where(and(eq(taxRegion.id, id), eq(taxRegion.storeId, storeId)));
}

// ---------------------------------------------------------------------------
// tax rates
// ---------------------------------------------------------------------------

export async function createTaxRateForStore(
  db: CommerceDatabase,
  storeId: string,
  body: CreateTaxRateRequest,
  actorId?: string
): Promise<TaxRateDTO> {
  const input = parseTaxRateInput(body);
  await getTaxRegionRow(db, storeId, input.taxRegionId);

  const id = newId(ID_PREFIX.taxRate);

  try {
    await db.insert(taxRate).values({
      id,
      storeId,
      taxRegionId: input.taxRegionId,
      rate: input.rate,
      code: input.code ?? null,
      name: input.name,
      isDefault: input.isDefault ?? true,
      isCombinable: input.isCombinable ?? false,
      createdBy: actorId ?? null,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "Tax rate code already exists in this region"
      );
    }
    throw error;
  }

  return await getTaxRateForStore(db, storeId, id);
}

export async function listTaxRatesForStore(
  db: CommerceDatabase,
  storeId: string,
  filters: { taxRegionId?: string } = {}
): Promise<TaxRateDTO[]> {
  const conditions = [
    eq(taxRate.storeId, storeId),
    isNull(taxRate.deletedAt),
  ];
  if (filters.taxRegionId) {
    conditions.push(eq(taxRate.taxRegionId, filters.taxRegionId));
  }

  const rows = await db
    .select()
    .from(taxRate)
    .where(and(...conditions))
    .orderBy(asc(taxRate.createdAt));

  const rules = await loadRulesForRates(
    db,
    storeId,
    rows.map((row) => row.id)
  );

  return rows.map((row) => toTaxRateDTO(row, rules.get(row.id) ?? []));
}

export async function getTaxRateForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<TaxRateDTO> {
  const row = await getTaxRateRow(db, storeId, id);
  const rules = await loadRulesForRates(db, storeId, [id]);
  return toTaxRateDTO(row, rules.get(id) ?? []);
}

export async function deleteTaxRateForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<void> {
  await getTaxRateRow(db, storeId, id);
  await db
    .update(taxRate)
    .set({ deletedAt: new Date() })
    .where(and(eq(taxRate.id, id), eq(taxRate.storeId, storeId)));
}

// ---------------------------------------------------------------------------
// tax rate rules
// ---------------------------------------------------------------------------

export async function createTaxRateRuleForStore(
  db: CommerceDatabase,
  storeId: string,
  body: CreateTaxRateRuleRequest,
  actorId?: string
): Promise<TaxRateRuleDTO> {
  const input = parseTaxRateRuleInput(body);
  await getTaxRateRow(db, storeId, input.taxRateId);

  const id = newId(ID_PREFIX.taxRateRule);

  try {
    await db.insert(taxRateRule).values({
      id,
      storeId,
      taxRateId: input.taxRateId,
      reference: input.reference,
      referenceId: input.referenceId,
      createdBy: actorId ?? null,
      metadata: input.metadata ?? null,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new CommerceError(
        "duplicate_error",
        "Tax rate rule already exists"
      );
    }
    throw error;
  }

  const [row] = await db
    .select()
    .from(taxRateRule)
    .where(and(eq(taxRateRule.id, id), eq(taxRateRule.storeId, storeId)))
    .limit(1);

  return toTaxRateRuleDTO(row!);
}

export async function listTaxRateRulesForStore(
  db: CommerceDatabase,
  storeId: string,
  filters: { taxRateId?: string } = {}
): Promise<TaxRateRuleDTO[]> {
  const conditions = [eq(taxRateRule.storeId, storeId)];
  if (filters.taxRateId) {
    conditions.push(eq(taxRateRule.taxRateId, filters.taxRateId));
  }

  const rows = await db
    .select()
    .from(taxRateRule)
    .where(and(...conditions))
    .orderBy(asc(taxRateRule.createdAt));

  return rows.map(toTaxRateRuleDTO);
}

export async function deleteTaxRateRuleForStore(
  db: CommerceDatabase,
  storeId: string,
  id: string
): Promise<void> {
  const [row] = await db
    .select({ id: taxRateRule.id })
    .from(taxRateRule)
    .where(and(eq(taxRateRule.id, id), eq(taxRateRule.storeId, storeId)))
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Tax rate rule not found");
  }

  await db
    .delete(taxRateRule)
    .where(and(eq(taxRateRule.id, id), eq(taxRateRule.storeId, storeId)));
}

// ---------------------------------------------------------------------------
// calculation
// ---------------------------------------------------------------------------

export async function calculateCartTaxLinesForStore(
  db: CommerceDatabase,
  storeId: string,
  address: { countryCode?: string | null; provinceCode?: string | null },
  items: TaxableItem[],
  shippingMethods: TaxableShippingMethod[],
  options: CartTaxCalculationOptions = {}
): Promise<CartTaxLines> {
  const result: CartTaxLines = {
    items: new Map(),
    shippingMethods: new Map(),
  };

  // `automatic_taxes = false` means the merchant is responsible for tax:
  // applying region rates here would silently override their setup.
  if (options.automaticTaxes === false) {
    return result;
  }

  const countryCode = address.countryCode?.trim().toLowerCase();
  if (!countryCode) {
    return result;
  }
  const provinceCode = address.provinceCode?.trim().toLowerCase() || null;

  const region = await resolveTaxRegion(
    db,
    storeId,
    countryCode,
    provinceCode
  );
  if (!region) {
    return result;
  }

  const rates = await db
    .select()
    .from(taxRate)
    .where(
      and(
        eq(taxRate.storeId, storeId),
        eq(taxRate.taxRegionId, region.id),
        isNull(taxRate.deletedAt)
      )
    )
    .orderBy(asc(taxRate.createdAt));

  if (rates.length === 0) {
    return result;
  }

  const rules = await loadRulesForRates(
    db,
    storeId,
    rates.map((rate) => rate.id)
  );

  for (const item of items) {
    const selected = selectApplicableRates(
      rates,
      rules,
      (rule) =>
        (rule.reference === "product" && rule.referenceId === item.productId) ||
        (rule.reference === "product_type" &&
          rule.referenceId === item.productTypeId) ||
        (rule.reference === "variant" && rule.referenceId === item.variantId)
    );
    if (selected.length > 0) {
      result.items.set(item.id, buildTaxLines(selected, item.id, "item"));
    }
  }

  for (const method of shippingMethods) {
    const selected = selectApplicableRates(
      rates,
      rules,
      (rule) =>
        rule.reference === "shipping_option" &&
        rule.referenceId === method.shippingOptionId
    );
    if (selected.length > 0) {
      result.shippingMethods.set(
        method.id,
        buildTaxLines(selected, method.id, "shipping")
      );
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// internals
// ---------------------------------------------------------------------------

async function resolveTaxRegion(
  db: CommerceDatabase,
  storeId: string,
  countryCode: string,
  provinceCode: string | null
): Promise<(typeof taxRegion.$inferSelect) | null> {
  if (provinceCode) {
    const [exact] = await db
      .select()
      .from(taxRegion)
      .where(
        and(
          eq(taxRegion.storeId, storeId),
          eq(taxRegion.countryCode, countryCode),
          eq(taxRegion.provinceCode, provinceCode),
          isNull(taxRegion.deletedAt)
        )
      )
      .limit(1);
    if (exact) {
      return exact;
    }
  }

  const [country] = await db
    .select()
    .from(taxRegion)
    .where(
      and(
        eq(taxRegion.storeId, storeId),
        eq(taxRegion.countryCode, countryCode),
        isNull(taxRegion.provinceCode),
        isNull(taxRegion.deletedAt)
      )
    )
    .limit(1);

  return country ?? null;
}

function selectApplicableRates(
  rates: TaxRateRow[],
  rulesByRate: Map<string, TaxRateRuleRow[]>,
  matches: (rule: TaxRateRuleRow) => boolean
): TaxRateRow[] {
  const applicable = rates.filter((rate) => {
    const rules = rulesByRate.get(rate.id) ?? [];
    if (rate.isDefault) {
      return true;
    }
    return rules.length > 0 && rules.some(matches);
  });

  if (applicable.length === 0) {
    return [];
  }

  const combinable = applicable.filter((rate) => rate.isCombinable);
  const nonCombinable = applicable
    .filter((rate) => !rate.isCombinable)
    .sort((a, b) => b.rate - a.rate);

  return [
    ...combinable,
    ...(nonCombinable.length > 0 ? [nonCombinable[0]] : []),
  ];
}

function buildTaxLines(
  rates: TaxRateRow[],
  lineId: string,
  prefix: "item" | "shipping"
): ComputedTaxLine[] {
  return rates.map((rate) => ({
    id: `caltl_${prefix}_${rate.id}_${lineId}`,
    description: rate.name,
    code: rate.code ?? null,
    rate: rate.rate,
    provider_id: "system",
    tax_rate_id: rate.id,
  }));
}

async function loadRatesForRegions(
  db: CommerceDatabase,
  storeId: string,
  regionIds: string[]
): Promise<Map<string, { rate: TaxRateRow; rules: TaxRateRuleRow[] }[]>> {
  const map = new Map<string, { rate: TaxRateRow; rules: TaxRateRuleRow[] }[]>();
  if (regionIds.length === 0) {
    return map;
  }

  const rates = await inChunks(regionIds, (part) =>
    db
      .select()
      .from(taxRate)
      .where(
        and(
          eq(taxRate.storeId, storeId),
          inArray(taxRate.taxRegionId, part),
          isNull(taxRate.deletedAt)
        )
      )
      .orderBy(asc(taxRate.createdAt))
  );

  const rules = await loadRulesForRates(
    db,
    storeId,
    rates.map((rate) => rate.id)
  );

  for (const rate of rates) {
    const list = map.get(rate.taxRegionId) ?? [];
    list.push({ rate, rules: rules.get(rate.id) ?? [] });
    map.set(rate.taxRegionId, list);
  }

  return map;
}

async function loadRulesForRates(
  db: CommerceDatabase,
  storeId: string,
  rateIds: string[]
): Promise<Map<string, TaxRateRuleRow[]>> {
  const map = new Map<string, TaxRateRuleRow[]>();
  if (rateIds.length === 0) {
    return map;
  }

  const rules = await inChunks(rateIds, (part) =>
    db
      .select()
      .from(taxRateRule)
      .where(
        and(
          eq(taxRateRule.storeId, storeId),
          inArray(taxRateRule.taxRateId, part)
        )
      )
      .orderBy(asc(taxRateRule.createdAt))
  );

  for (const rule of rules) {
    const list = map.get(rule.taxRateId) ?? [];
    list.push(rule);
    map.set(rule.taxRateId, list);
  }

  return map;
}

async function getTaxRegionRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(taxRegion)
    .where(
      and(
        eq(taxRegion.id, id),
        eq(taxRegion.storeId, storeId),
        isNull(taxRegion.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Tax region not found");
  }

  return row;
}

async function getTaxRateRow(
  db: CommerceDatabase,
  storeId: string,
  id: string
) {
  const [row] = await db
    .select()
    .from(taxRate)
    .where(
      and(
        eq(taxRate.id, id),
        eq(taxRate.storeId, storeId),
        isNull(taxRate.deletedAt)
      )
    )
    .limit(1);

  if (!row) {
    throw new CommerceError("not_found", "Tax rate not found");
  }

  return row;
}

// ---------------------------------------------------------------------------
// input parsing
// ---------------------------------------------------------------------------

function parseTaxRegionInput(input: CreateTaxRegionRequest): {
  countryCode: string;
  provinceCode?: string;
  providerId?: string;
  metadata?: Metadata;
} {
  assertRequestObject(input);
  const countryCode = requiredString(input, "country_code", {
    maxLength: 2,
  }).toLowerCase();
  if (!/^[a-z]{2}$/.test(countryCode)) {
    throw new CommerceError(
      "invalid_data",
      "country_code must be a two-letter ISO code"
    );
  }
  const provinceCode = optionalString(input, "province_code", {
    maxLength: 10,
  });
  const providerId = optionalString(input, "provider_id", { maxLength: 64 });
  const metadata = optionalMetadata(input, "metadata");

  return {
    countryCode,
    ...(provinceCode !== undefined
      ? { provinceCode: provinceCode.toLowerCase() }
      : {}),
    ...(providerId !== undefined ? { providerId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseTaxRateInput(input: CreateTaxRateRequest): {
  taxRegionId: string;
  rate: number;
  name: string;
  code?: string;
  isDefault?: boolean;
  isCombinable?: boolean;
  metadata?: Metadata;
} {
  assertRequestObject(input);
  const rate = input.rate;
  if (
    typeof rate !== "number" ||
    !Number.isFinite(rate) ||
    rate < 0 ||
    rate > 100
  ) {
    throw new CommerceError(
      "invalid_data",
      "rate must be a number between 0 and 100"
    );
  }
  const code = optionalString(input, "code", { maxLength: 64 });
  const isDefault = optionalBoolean(input, "is_default");
  const isCombinable = optionalBoolean(input, "is_combinable");
  const metadata = optionalMetadata(input, "metadata");

  return {
    taxRegionId: requiredString(input, "tax_region_id", { maxLength: 64 }),
    rate,
    name: requiredString(input, "name", { maxLength: 120 }),
    ...(code !== undefined ? { code } : {}),
    ...(isDefault !== undefined ? { isDefault } : {}),
    ...(isCombinable !== undefined ? { isCombinable } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseTaxRateRuleInput(input: CreateTaxRateRuleRequest): {
  taxRateId: string;
  reference: TaxRateRuleReference;
  referenceId: string;
  metadata?: Metadata;
} {
  assertRequestObject(input);
  const reference = optionalEnum(
    input,
    "reference",
    TAX_RATE_RULE_REFERENCES
  );
  if (!reference) {
    throw new CommerceError(
      "invalid_data",
      `reference must be one of: ${TAX_RATE_RULE_REFERENCES.join(", ")}`
    );
  }
  const metadata = optionalMetadata(input, "metadata");

  return {
    taxRateId: requiredString(input, "tax_rate_id", { maxLength: 64 }),
    reference,
    referenceId: requiredString(input, "reference_id", { maxLength: 64 }),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}
