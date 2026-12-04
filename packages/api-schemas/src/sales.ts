import { z } from "zod";
import {
  API_KEY_TYPES,
  APPLICATION_ALLOCATIONS,
  APPLICATION_METHOD_TYPES,
  APPLICATION_TARGET_TYPES,
  CAMPAIGN_BUDGET_TYPES,
  PROMOTION_RULE_OPERATORS,
  PROMOTION_STATUSES,
  PROMOTION_TYPES,
  STORE_STATUSES,
  TAX_RATE_RULE_REFERENCES,
} from "@edgecart/contract";
import {
  idSchema,
  isoDateSchema,
  optionalBoolean,
  optionalIdSchema,
  optionalMetadataSchema,
  optionalString,
  requiredString,
  stringArraySchema,
} from "./common";

/**
 * Optional string where `null` and `""` clear the field. Absent fields stay
 * absent, so update payloads only patch what the caller sent.
 */
const clearableString = (maxLength: number) =>
  z
    .string()
    .trim()
    .max(maxLength)
    .nullable()
    .optional()
    .transform((value) => (value === "" ? null : value));

/** Optional string that rejects an explicitly empty value when present. */
const optionalNonEmptyString = (maxLength: number) =>
  optionalString(maxLength).refine(
    (value) => value === undefined || value !== "",
    { message: "must be a non-empty string" }
  );

/**
 * Address default flags: an explicit `null` cleared the flag in the old
 * parsers, so it maps to `false` instead of absent.
 */
const clearableBoolean = () =>
  z
    .boolean()
    .nullable()
    .optional()
    .transform((value) => (value === null ? false : value));

/**
 * Mirrors `slugify` in `@edgecart/commerce-core`. Store handles are normalized
 * from the wire value before they reach the domain layer, so the schema owns
 * the static normalization.
 */
function slugifyHandle(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/[^\x00-\x7F]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

const optionalHandleSchema = optionalString(80).refine(
  (value) =>
    value === undefined || value === "" || slugifyHandle(value) !== "",
  { message: "handle must contain at least one letter or number" }
);

/** Store domains are stored without protocol, path, or surrounding spaces. */
function normalizeDomain(value: string): string {
  return value
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .trim()
    .toLowerCase();
}

function uniqueStrings(values: readonly string[]): string[] {
  return Array.from(new Set(values));
}

function uniqueLowercaseStrings(values: readonly string[]): string[] {
  return Array.from(new Set(values.map((value) => value.toLowerCase())));
}

export const createApiKeySchema = z
  .object({
    title: requiredString(200),
    type: z.enum(API_KEY_TYPES).optional(),
    sales_channel_ids: stringArraySchema.optional(),
  })
  .transform((body) => ({
    title: body.title,
    type: body.type ?? "publishable",
    salesChannelIds: uniqueStrings(body.sales_channel_ids ?? []),
  }));

export const customerAddressSchema = z
  .object({
    address_name: clearableString(200),
    is_default_shipping: clearableBoolean(),
    is_default_billing: clearableBoolean(),
    company: clearableString(200),
    first_name: clearableString(100),
    last_name: clearableString(100),
    address_1: clearableString(500),
    address_2: clearableString(500),
    city: clearableString(100),
    country_code: clearableString(2),
    province: clearableString(100),
    postal_code: clearableString(32),
    phone: clearableString(32),
    metadata: optionalMetadataSchema,
  })
  .transform((address) => ({
    ...(address.address_name !== undefined
      ? { addressName: address.address_name }
      : {}),
    ...(address.is_default_shipping !== undefined
      ? { isDefaultShipping: address.is_default_shipping }
      : {}),
    ...(address.is_default_billing !== undefined
      ? { isDefaultBilling: address.is_default_billing }
      : {}),
    ...(address.company !== undefined ? { company: address.company } : {}),
    ...(address.first_name !== undefined
      ? { firstName: address.first_name }
      : {}),
    ...(address.last_name !== undefined
      ? { lastName: address.last_name }
      : {}),
    ...(address.address_1 !== undefined
      ? { address1: address.address_1 }
      : {}),
    ...(address.address_2 !== undefined
      ? { address2: address.address_2 }
      : {}),
    ...(address.city !== undefined ? { city: address.city } : {}),
    ...(address.country_code !== undefined
      ? {
          countryCode:
            address.country_code === null
              ? null
              : address.country_code.toUpperCase(),
        }
      : {}),
    ...(address.province !== undefined ? { province: address.province } : {}),
    ...(address.postal_code !== undefined
      ? { postalCode: address.postal_code }
      : {}),
    ...(address.phone !== undefined ? { phone: address.phone } : {}),
    ...(address.metadata !== undefined ? { metadata: address.metadata } : {}),
  }));

export const createCustomerSchema = z
  .object({
    company_name: optionalString(200),
    first_name: optionalString(100),
    last_name: optionalString(100),
    email: optionalString(320),
    phone: optionalString(32),
    has_account: optionalBoolean(),
    created_by: optionalIdSchema,
    auth_user_id: optionalIdSchema,
    metadata: optionalMetadataSchema,
    addresses: z.array(customerAddressSchema).optional(),
  })
  .transform((body) => ({
    ...(body.company_name !== undefined
      ? { companyName: body.company_name }
      : {}),
    ...(body.first_name !== undefined ? { firstName: body.first_name } : {}),
    ...(body.last_name !== undefined ? { lastName: body.last_name } : {}),
    ...(body.email !== undefined ? { email: body.email } : {}),
    ...(body.phone !== undefined ? { phone: body.phone } : {}),
    hasAccount: body.has_account ?? false,
    ...(body.created_by !== undefined ? { createdBy: body.created_by } : {}),
    ...(body.auth_user_id !== undefined
      ? { authUserId: body.auth_user_id }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    addresses: body.addresses ?? [],
  }))
  .superRefine((input, ctx) => {
    if (input.addresses.filter((address) => address.isDefaultShipping).length > 1) {
      ctx.addIssue({
        code: "custom",
        message: "At most one address can be the default shipping address",
        path: ["addresses"],
      });
    }
    if (input.addresses.filter((address) => address.isDefaultBilling).length > 1) {
      ctx.addIssue({
        code: "custom",
        message: "At most one address can be the default billing address",
        path: ["addresses"],
      });
    }
  });

export const updateCustomerSchema = z
  .object({
    company_name: clearableString(200),
    first_name: clearableString(100),
    last_name: clearableString(100),
    email: clearableString(320),
    phone: clearableString(32),
    has_account: optionalBoolean(),
    auth_user_id: clearableString(64),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    ...(body.company_name !== undefined
      ? { companyName: body.company_name }
      : {}),
    ...(body.first_name !== undefined ? { firstName: body.first_name } : {}),
    ...(body.last_name !== undefined ? { lastName: body.last_name } : {}),
    ...(body.email !== undefined ? { email: body.email } : {}),
    ...(body.phone !== undefined ? { phone: body.phone } : {}),
    ...(body.has_account !== undefined
      ? { hasAccount: body.has_account }
      : {}),
    ...(body.auth_user_id !== undefined
      ? { authUserId: body.auth_user_id }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const createCustomerGroupSchema = z
  .object({
    name: requiredString(120),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    name: body.name,
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const updateCustomerGroupSchema = z
  .object({
    name: requiredString(120),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    name: body.name,
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const updateCustomerGroupMembersSchema = z
  .object({
    add: z.array(z.string().min(1)).max(200).optional(),
    remove: z.array(z.string().min(1)).max(200).optional(),
  })
  .transform((body) => ({
    add: uniqueStrings(body.add ?? []),
    remove: uniqueStrings(body.remove ?? []),
  }));

export const createSalesChannelSchema = z
  .object({
    name: requiredString(200),
    description: optionalString(),
    is_disabled: optionalBoolean(),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    name: body.name,
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    isDisabled: body.is_disabled ?? false,
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

const countryCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2}$/)
  .transform((value) => value.toLowerCase());

export const createRegionSchema = z
  .object({
    name: requiredString(120),
    currency_code: requiredString(3),
    automatic_taxes: optionalBoolean(),
    countries: z.array(countryCodeSchema).optional(),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    name: body.name,
    currencyCode: body.currency_code.toLowerCase(),
    automaticTaxes: body.automatic_taxes ?? true,
    countries: uniqueLowercaseStrings(body.countries ?? []),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const updateRegionSchema = z
  .object({
    name: optionalNonEmptyString(120),
    currency_code: optionalString(3),
    automatic_taxes: optionalBoolean(),
    countries: z.array(countryCodeSchema).optional(),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.currency_code !== undefined
      ? { currencyCode: body.currency_code.toLowerCase() }
      : {}),
    ...(body.automatic_taxes !== undefined
      ? { automaticTaxes: body.automatic_taxes }
      : {}),
    ...(body.countries !== undefined
      ? { countries: uniqueLowercaseStrings(body.countries) }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

const storeStatusSchema = z.enum(STORE_STATUSES);

export const createStoreSchema = z
  .object({
    name: requiredString(120),
    handle: optionalHandleSchema,
    domain: optionalString(253),
    description: optionalString(2000),
    logo_url: optionalString(500),
    status: storeStatusSchema.optional(),
    timezone: optionalString(64),
    currency_code: optionalString(3),
    locale_code: optionalString(35),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => {
    const handle = body.handle ? slugifyHandle(body.handle) : undefined;
    const domain = body.domain ? normalizeDomain(body.domain) : undefined;

    return {
      name: body.name,
      ...(handle ? { handle } : {}),
      ...(domain ? { domain } : {}),
      ...(body.description !== undefined
        ? { description: body.description }
        : {}),
      ...(body.logo_url !== undefined ? { logoUrl: body.logo_url } : {}),
      status: body.status ?? "active",
      timezone: body.timezone ?? "UTC",
      currencyCode: (body.currency_code ?? "usd").toLowerCase(),
      localeCode: body.locale_code ?? "en-US",
      ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    };
  });

export const updateStoreSchema = z
  .object({
    name: optionalNonEmptyString(120),
    handle: optionalHandleSchema,
    domain: optionalString(253),
    description: optionalString(2000),
    logo_url: optionalString(500),
    status: storeStatusSchema.optional(),
    timezone: optionalString(64),
    default_region_id: optionalIdSchema,
    default_sales_channel_id: optionalIdSchema,
    default_location_id: optionalIdSchema,
    metadata: optionalMetadataSchema,
  })
  .transform((body) => {
    const handle = body.handle ? slugifyHandle(body.handle) : undefined;
    // An explicit empty string clears the domain; an absent field leaves it
    // untouched.
    const domain =
      body.domain === undefined
        ? undefined
        : body.domain === ""
          ? ""
          : normalizeDomain(body.domain);

    return {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(handle ? { handle } : {}),
      ...(domain !== undefined ? { domain } : {}),
      ...(body.description !== undefined
        ? { description: body.description }
        : {}),
      ...(body.logo_url !== undefined ? { logoUrl: body.logo_url } : {}),
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(body.timezone !== undefined ? { timezone: body.timezone } : {}),
      ...(body.default_region_id !== undefined
        ? { defaultRegionId: body.default_region_id }
        : {}),
      ...(body.default_sales_channel_id !== undefined
        ? { defaultSalesChannelId: body.default_sales_channel_id }
        : {}),
      ...(body.default_location_id !== undefined
        ? { defaultLocationId: body.default_location_id }
        : {}),
      ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    };
  });

const taxRateRuleReferenceSchema = z.enum(TAX_RATE_RULE_REFERENCES);

export const createTaxRegionSchema = z
  .object({
    country_code: countryCodeSchema,
    province_code: optionalString(10),
    provider_id: optionalIdSchema,
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    countryCode: body.country_code,
    ...(body.province_code !== undefined
      ? { provinceCode: body.province_code.toLowerCase() }
      : {}),
    ...(body.provider_id !== undefined ? { providerId: body.provider_id } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const createTaxRateSchema = z
  .object({
    tax_region_id: idSchema,
    rate: z.number().finite().min(0).max(100),
    name: requiredString(120),
    code: optionalString(64),
    is_default: optionalBoolean(),
    is_combinable: optionalBoolean(),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    taxRegionId: body.tax_region_id,
    rate: body.rate,
    name: body.name,
    ...(body.code !== undefined ? { code: body.code } : {}),
    ...(body.is_default !== undefined ? { isDefault: body.is_default } : {}),
    ...(body.is_combinable !== undefined
      ? { isCombinable: body.is_combinable }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const createTaxRateRuleSchema = z
  .object({
    tax_rate_id: idSchema,
    reference: taxRateRuleReferenceSchema,
    reference_id: idSchema,
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    taxRateId: body.tax_rate_id,
    reference: body.reference,
    referenceId: body.reference_id,
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

const campaignBudgetSchema = z.object({
  type: z.enum(CAMPAIGN_BUDGET_TYPES),
  limit: z.number().int().positive(),
});

export const createCampaignSchema = z
  .object({
    name: requiredString(120),
    description: optionalString(500),
    campaign_identifier: optionalString(120),
    starts_at: z.union([isoDateSchema, z.null()]).optional(),
    ends_at: z.union([isoDateSchema, z.null()]).optional(),
    budget: campaignBudgetSchema.optional(),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    name: body.name,
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.campaign_identifier !== undefined
      ? { campaignIdentifier: body.campaign_identifier }
      : {}),
    ...(body.starts_at !== undefined && body.starts_at !== null
      ? { startsAt: new Date(body.starts_at) }
      : {}),
    ...(body.ends_at !== undefined && body.ends_at !== null
      ? { endsAt: new Date(body.ends_at) }
      : {}),
    ...(body.budget !== undefined ? { budget: body.budget } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }))
  .superRefine((input, ctx) => {
    if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt) {
      ctx.addIssue({
        code: "custom",
        message: "ends_at must be after starts_at",
        path: ["ends_at"],
      });
    }
  });

const applicationMethodTypeSchema = z.enum(APPLICATION_METHOD_TYPES);
const applicationTargetTypeSchema = z.enum(APPLICATION_TARGET_TYPES);
const applicationAllocationSchema = z.enum(APPLICATION_ALLOCATIONS);
const promotionTypeSchema = z.enum(PROMOTION_TYPES);
const promotionStatusSchema = z.enum(PROMOTION_STATUSES);
const promotionRuleOperatorSchema = z.enum(PROMOTION_RULE_OPERATORS);

const applicationMethodSchema = z
  .object({
    type: applicationMethodTypeSchema,
    target_type: applicationTargetTypeSchema,
    value: z.number().finite(),
    currency_code: optionalString(3),
    max_quantity: z.number().int().positive().optional(),
    buy_rules_min_quantity: z.number().int().positive().optional(),
    apply_to_quantity: z.number().int().positive().optional(),
    allocation: applicationAllocationSchema.optional(),
    target_selection_strategy: optionalString(120),
    metadata: optionalMetadataSchema,
  })
  .superRefine((method, ctx) => {
    if (
      method.type === "percentage" &&
      (method.value < 0 || method.value > 100)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "percentage value must be between 0 and 100",
        path: ["value"],
      });
    }
    if (
      method.type === "fixed" &&
      (!Number.isInteger(method.value) || method.value <= 0)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "fixed value must be a positive integer in minor units",
        path: ["value"],
      });
    }
    if (method.type === "fixed" && method.currency_code === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "currency_code is required for fixed promotions",
        path: ["currency_code"],
      });
    }
  })
  .transform((method) => ({
    type: method.type,
    targetType: method.target_type,
    value:
      method.type === "percentage"
        ? Math.round(method.value * 10000) / 10000
        : method.value,
    ...(method.currency_code !== undefined
      ? { currencyCode: method.currency_code }
      : {}),
    ...(method.max_quantity !== undefined
      ? { maxQuantity: method.max_quantity }
      : {}),
    ...(method.buy_rules_min_quantity !== undefined
      ? { buyRulesMinQuantity: method.buy_rules_min_quantity }
      : {}),
    ...(method.apply_to_quantity !== undefined
      ? { applyToQuantity: method.apply_to_quantity }
      : {}),
    allocation: method.allocation ?? "each",
    ...(method.target_selection_strategy !== undefined
      ? { targetSelectionStrategy: method.target_selection_strategy }
      : {}),
    ...(method.metadata !== undefined ? { metadata: method.metadata } : {}),
  }));

const promotionRuleSchema = z
  .object({
    attribute: requiredString(120),
    operator: promotionRuleOperatorSchema,
    values: z.array(z.union([z.string(), z.number().finite()])).min(1),
    metadata: optionalMetadataSchema,
  })
  .transform((rule) => ({
    attribute: rule.attribute,
    operator: rule.operator,
    values: rule.values,
    ...(rule.metadata !== undefined ? { metadata: rule.metadata } : {}),
  }));

export const createPromotionSchema = z
  .object({
    code: optionalString(64),
    is_automatic: optionalBoolean(),
    is_tax_inclusive: optionalBoolean(),
    limit: z.number().int().positive().optional(),
    type: promotionTypeSchema.optional(),
    status: promotionStatusSchema.optional(),
    campaign_id: optionalIdSchema,
    metadata: optionalMetadataSchema,
    application_method: applicationMethodSchema,
    rules: z.array(promotionRuleSchema).optional(),
  })
  .transform((body) => ({
    ...(body.code !== undefined ? { code: body.code.toUpperCase() } : {}),
    isAutomatic: body.is_automatic ?? false,
    isTaxInclusive: body.is_tax_inclusive ?? false,
    ...(body.limit !== undefined ? { limit: body.limit } : {}),
    type: body.type ?? "standard",
    status: body.status ?? "draft",
    ...(body.campaign_id !== undefined
      ? { campaignId: body.campaign_id }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    applicationMethod: body.application_method,
    rules: body.rules ?? [],
  }))
  .superRefine((input, ctx) => {
    if (!input.isAutomatic && !input.code) {
      ctx.addIssue({
        code: "custom",
        message: "code is required unless the promotion is automatic",
        path: ["code"],
      });
    }
  });

export const updatePromotionSchema = z
  .object({
    code: optionalString(64),
    is_automatic: optionalBoolean(),
    is_tax_inclusive: optionalBoolean(),
    limit: z.union([z.number().int().positive(), z.null()]).optional(),
    type: promotionTypeSchema.optional(),
    status: promotionStatusSchema.optional(),
    campaign_id: z.union([idSchema, z.null()]).optional(),
    metadata: optionalMetadataSchema,
    application_method: applicationMethodSchema.optional(),
  })
  .transform((body) => ({
    ...(body.code !== undefined ? { code: body.code.toUpperCase() } : {}),
    ...(body.is_automatic !== undefined
      ? { isAutomatic: body.is_automatic }
      : {}),
    ...(body.is_tax_inclusive !== undefined
      ? { isTaxInclusive: body.is_tax_inclusive }
      : {}),
    ...(body.limit !== undefined ? { limit: body.limit } : {}),
    ...(body.type !== undefined ? { type: body.type } : {}),
    ...(body.status !== undefined ? { status: body.status } : {}),
    ...(body.campaign_id !== undefined
      ? { campaignId: body.campaign_id }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    ...(body.application_method !== undefined
      ? { applicationMethod: body.application_method }
      : {}),
  }));

export const promotionRuleCreateSchema = promotionRuleSchema;

export const addPromotionToCartSchema = z.object({
  code: requiredString(64),
});

export type CreateApiKeyInput = z.output<typeof createApiKeySchema>;
export type CustomerAddressInput = z.output<typeof customerAddressSchema>;
export type CreateCustomerInput = z.output<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.output<typeof updateCustomerSchema>;
export type CreateCustomerGroupInput = z.output<
  typeof createCustomerGroupSchema
>;
export type UpdateCustomerGroupInput = z.output<
  typeof updateCustomerGroupSchema
>;
export type UpdateCustomerGroupMembersInput = z.output<
  typeof updateCustomerGroupMembersSchema
>;
export type CreateSalesChannelInput = z.output<
  typeof createSalesChannelSchema
>;
export type CreateRegionInput = z.output<typeof createRegionSchema>;
export type UpdateRegionInput = z.output<typeof updateRegionSchema>;
export type CreateStoreInput = z.output<typeof createStoreSchema>;
export type UpdateStoreInput = z.output<typeof updateStoreSchema>;
export type CreateTaxRegionInput = z.output<typeof createTaxRegionSchema>;
export type CreateTaxRateInput = z.output<typeof createTaxRateSchema>;
export type CreateTaxRateRuleInput = z.output<typeof createTaxRateRuleSchema>;
export type CreateCampaignInput = z.output<typeof createCampaignSchema>;
export type CreatePromotionInput = z.output<typeof createPromotionSchema>;
export type UpdatePromotionInput = z.output<typeof updatePromotionSchema>;
export type PromotionRuleInput = z.output<typeof promotionRuleCreateSchema>;
export type AddPromotionToCartInput = z.output<
  typeof addPromotionToCartSchema
>;
