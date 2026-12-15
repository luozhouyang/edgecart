import { normalizeLocaleCode } from "@edgecart/commerce-core";
import { z } from "zod";
import {
  API_KEY_TYPES,
  APPLICATION_ALLOCATIONS,
  APPLICATION_METHOD_TYPES,
  APPLICATION_TARGET_TYPES,
  CAMPAIGN_BUDGET_TYPES,
  CUSTOMER_SEGMENT_RULE_FIELDS,
  CUSTOMER_SEGMENT_RULE_MATCHES,
  CUSTOMER_SEGMENT_RULE_OPERATORS,
  PROMOTION_RULE_OPERATORS,
  PROMOTION_STATUSES,
  PROMOTION_TYPES,
  STORE_STATUSES,
  TAX_RATE_RULE_REFERENCES,
  parseCustomerSegmentMetafieldField,
} from "@edgecart/contract";
import type {
  CustomerSegmentRuleField,
  CustomerSegmentRules,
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
    .transform((value) => (value === "" ? null : value))
    .optional();

/** Optional string that rejects an explicitly empty value when present. */
const optionalNonEmptyString = (maxLength: number) =>
  optionalString(maxLength)
    .refine((value) => value === undefined || value !== "", {
      message: "must be a non-empty string",
    })
    .optional();

/**
 * Address default flags: an explicit `null` clears the flag, so it maps to
 * `false` instead of absent.
 */
const clearableBoolean = () =>
  z
    .boolean()
    .nullable()
    .transform((value) => (value === null ? false : value))
    .optional();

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

const optionalHandleSchema = optionalString(80)
  .refine(
    (value) =>
      value === undefined || value === "" || slugifyHandle(value) !== "",
    { message: "handle must contain at least one letter or number" }
  )
  .optional();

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

const sluggedHandleSchema = optionalHandleSchema
  .transform((value) => (value ? slugifyHandle(value) : undefined))
  .optional();

const normalizedDomainSchema = optionalString(253)
  .transform((value) => (value ? normalizeDomain(value) : undefined))
  .optional();

const clearableDomainSchema = optionalString(253)
  .transform((value) =>
    value === undefined ? undefined : value === "" ? "" : normalizeDomain(value)
  )
  .optional();

const lowercaseCountryCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{2}$/)
  .toLowerCase();

export const createApiKeySchema = z.object({
  title: requiredString(200),
  type: z.enum(API_KEY_TYPES).default("publishable"),
  salesChannelIds: stringArraySchema.default([]).transform(uniqueStrings),
});

export const customerAddressSchema = z.object({
  addressName: clearableString(200),
  isDefaultShipping: clearableBoolean(),
  isDefaultBilling: clearableBoolean(),
  company: clearableString(200),
  firstName: clearableString(100),
  lastName: clearableString(100),
  address1: clearableString(500),
  address2: clearableString(500),
  city: clearableString(100),
  countryCode: clearableString(2)
    .transform((value) =>
      value === null || value === undefined ? value : value.toUpperCase()
    )
    .optional(),
  province: clearableString(100),
  postalCode: clearableString(32),
  phone: clearableString(32),
  metadata: optionalMetadataSchema,
});

export const createCustomerSchema = z
  .object({
    companyName: optionalString(200),
    firstName: optionalString(100),
    lastName: optionalString(100),
    email: optionalString(320),
    phone: optionalString(32),
    hasAccount: z.boolean().default(false),
    createdBy: optionalIdSchema,
    authUserId: optionalIdSchema,
    metadata: optionalMetadataSchema,
    addresses: z.array(customerAddressSchema).default([]),
  })
  .superRefine((input, ctx) => {
    if (
      input.addresses.filter((address) => address.isDefaultShipping).length > 1
    ) {
      ctx.addIssue({
        code: "custom",
        message: "At most one address can be the default shipping address",
        path: ["addresses"],
      });
    }
    if (
      input.addresses.filter((address) => address.isDefaultBilling).length > 1
    ) {
      ctx.addIssue({
        code: "custom",
        message: "At most one address can be the default billing address",
        path: ["addresses"],
      });
    }
  });

export const updateCustomerSchema = z.object({
  companyName: clearableString(200),
  firstName: clearableString(100),
  lastName: clearableString(100),
  email: clearableString(320),
  phone: clearableString(32),
  hasAccount: optionalBoolean(),
  metadata: optionalMetadataSchema,
  /** Optimistic concurrency token from the last read. */
  updatedAt: isoDateSchema.optional(),
});

export const createCustomerGroupSchema = z.object({
  name: requiredString(120),
  metadata: optionalMetadataSchema,
});

export const updateCustomerGroupSchema = z.object({
  name: requiredString(120),
  metadata: optionalMetadataSchema,
});

export const updateCustomerGroupMembersSchema = z.object({
  add: z.array(z.string().min(1)).max(200).default([]).transform(uniqueStrings),
  remove: z.array(z.string().min(1)).max(200).default([]).transform(uniqueStrings),
});

const customerSegmentRuleScalarSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
]);

const customerSegmentRuleFieldSchema = z
  .string()
  .refine(
    (value) =>
      (CUSTOMER_SEGMENT_RULE_FIELDS as readonly string[]).includes(value) ||
      parseCustomerSegmentMetafieldField(value) !== null,
    { message: "Unsupported customer segment rule field" }
  )
  .transform((value) => value as CustomerSegmentRuleField);

const customerSegmentRuleConditionSchema = z.object({
  field: customerSegmentRuleFieldSchema,
  operator: z.enum(CUSTOMER_SEGMENT_RULE_OPERATORS),
  // `exists` has no meaningful value; other operators require one and the
  // service validator rejects missing/invalid values fail-closed.
  value: z
    .union([
      customerSegmentRuleScalarSchema,
      z.array(customerSegmentRuleScalarSchema),
    ])
    .nullable()
    .optional(),
});

const customerSegmentRuleGroupSchema: z.ZodType<CustomerSegmentRules> = z.lazy(
  () =>
    z.object({
      match: z.enum(CUSTOMER_SEGMENT_RULE_MATCHES),
      conditions: z
        .array(
          z.union([
            customerSegmentRuleGroupSchema,
            customerSegmentRuleConditionSchema,
          ])
        )
        .min(1),
    })
);

export const createCustomerSegmentSchema = z.object({
  name: requiredString(120),
  description: clearableString(2000),
  rules: customerSegmentRuleGroupSchema,
});

export const updateCustomerSegmentSchema = z.object({
  name: optionalNonEmptyString(120),
  description: clearableString(2000),
  rules: customerSegmentRuleGroupSchema.optional(),
});

export const previewCustomerSegmentSchema = z.object({
  rules: customerSegmentRuleGroupSchema,
});

export const createSalesChannelSchema = z.object({
  name: requiredString(200),
  description: optionalString(),
  isDisabled: z.boolean().default(false),
  metadata: optionalMetadataSchema,
});

const countryCodeSchema = lowercaseCountryCodeSchema;

export const createRegionSchema = z.object({
  name: requiredString(120),
  currencyCode: requiredString(3).toLowerCase(),
  automaticTaxes: z.boolean().default(true),
  countries: z.array(countryCodeSchema).default([]).transform(uniqueStrings),
  metadata: optionalMetadataSchema,
});

export const updateRegionSchema = z.object({
  name: optionalNonEmptyString(120),
  currencyCode: optionalString(3)
    .transform((value) => value?.toLowerCase())
    .optional(),
  automaticTaxes: optionalBoolean(),
  countries: z
    .array(countryCodeSchema)
    .optional()
    .transform((value) => (value ? uniqueStrings(value) : undefined))
    .optional(),
  metadata: optionalMetadataSchema,
});

const storeStatusSchema = z.enum(STORE_STATUSES);

/**
 * Store locales are canonical BCP-47 tags. Normalization happens here so the
 * service and the database only ever see canonical codes; already stored
 * values are untouched and keep resolving.
 */
const localeCodeSchema = z
  .string()
  .trim()
  .max(35)
  .transform((value) => normalizeLocaleCode(value))
  .refine((value): value is string => value !== null, {
    message: "must be a valid BCP-47 language tag",
  });

export const createStoreSchema = z.object({
  name: requiredString(120),
  handle: sluggedHandleSchema,
  domain: normalizedDomainSchema,
  description: optionalString(2000),
  logoUrl: optionalString(500),
  status: storeStatusSchema.default("active"),
  timezone: z.string().trim().max(64).default("UTC"),
  currencyCode: z.string().trim().max(3).toLowerCase().default("usd"),
  localeCode: localeCodeSchema.default("en-US"),
  metadata: optionalMetadataSchema,
});

export const updateStoreSchema = z.object({
  name: optionalNonEmptyString(120),
  handle: sluggedHandleSchema,
  domain: clearableDomainSchema,
  description: optionalString(2000),
  logoUrl: optionalString(500),
  status: storeStatusSchema.optional(),
  timezone: optionalString(64),
  defaultRegionId: optionalIdSchema,
  defaultSalesChannelId: optionalIdSchema,
  defaultLocationId: optionalIdSchema,
  metadata: optionalMetadataSchema,
});

export const createStoreLocaleSchema = z.object({
  localeCode: localeCodeSchema,
});

const taxRateRuleReferenceSchema = z.enum(TAX_RATE_RULE_REFERENCES);

export const createTaxRegionSchema = z.object({
  countryCode: countryCodeSchema,
  provinceCode: optionalString(10)
    .transform((value) => value?.toLowerCase())
    .optional(),
  providerId: optionalIdSchema,
  metadata: optionalMetadataSchema,
});

export const createTaxRateSchema = z.object({
  taxRegionId: idSchema,
  rate: z.number().min(0).max(100),
  name: requiredString(120),
  code: optionalString(64),
  isDefault: optionalBoolean(),
  isCombinable: optionalBoolean(),
  metadata: optionalMetadataSchema,
});

export const createTaxRateRuleSchema = z.object({
  taxRateId: idSchema,
  reference: taxRateRuleReferenceSchema,
  referenceId: idSchema,
  metadata: optionalMetadataSchema,
});

const campaignBudgetSchema = z.object({
  type: z.enum(CAMPAIGN_BUDGET_TYPES),
  limit: z.number().int().positive(),
});

const campaignDateSchema = z
  .union([isoDateSchema, z.null()])
  .optional()
  .transform((value) => (value ? new Date(value) : undefined))
  .optional();

export const createCampaignSchema = z
  .object({
    name: requiredString(120),
    description: optionalString(500),
    campaignIdentifier: optionalString(120),
    startsAt: campaignDateSchema,
    endsAt: campaignDateSchema,
    budget: campaignBudgetSchema.optional(),
    metadata: optionalMetadataSchema,
  })
  .superRefine((input, ctx) => {
    if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt) {
      ctx.addIssue({
        code: "custom",
        message: "endsAt must be after startsAt",
        path: ["endsAt"],
      });
    }
  });

export const updateCampaignSchema = z.object({
  name: optionalNonEmptyString(120),
  description: clearableString(500),
  campaignIdentifier: clearableString(120),
  startsAt: z.union([isoDateSchema, z.null()]).optional(),
  endsAt: z.union([isoDateSchema, z.null()]).optional(),
  budgetType: z.enum(CAMPAIGN_BUDGET_TYPES).nullable().optional(),
  budgetLimit: z.number().int().positive().nullable().optional(),
  budgetUsed: z.number().int().min(0).optional(),
  metadata: optionalMetadataSchema,
  updatedAt: isoDateSchema.optional(),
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
    targetType: applicationTargetTypeSchema,
    value: z.number(),
    currencyCode: optionalString(3),
    maxQuantity: z.number().int().positive().optional(),
    buyRulesMinQuantity: z.number().int().positive().optional(),
    applyToQuantity: z.number().int().positive().optional(),
    allocation: applicationAllocationSchema.default("each"),
    targetSelectionStrategy: optionalString(120),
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
    if (method.type === "fixed" && method.currencyCode === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "currencyCode is required for fixed promotions",
        path: ["currencyCode"],
      });
    }
  })
  .transform((method) => ({
    ...method,
    value:
      method.type === "percentage"
        ? Math.round(method.value * 10000) / 10000
        : method.value,
  }));

const promotionRuleSchema = z.object({
  attribute: requiredString(120),
  operator: promotionRuleOperatorSchema,
  values: z.array(z.union([z.string(), z.number()])).min(1),
  metadata: optionalMetadataSchema,
});

export const createPromotionSchema = z
  .object({
    code: optionalString(64)
      .transform((value) => value?.toUpperCase())
      .optional(),
    isAutomatic: z.boolean().default(false),
    isTaxInclusive: z.boolean().default(false),
    limit: z.number().int().positive().optional(),
    type: promotionTypeSchema.default("standard"),
    status: promotionStatusSchema.default("draft"),
    campaignId: optionalIdSchema,
    metadata: optionalMetadataSchema,
    applicationMethod: applicationMethodSchema,
    rules: z.array(promotionRuleSchema).default([]),
  })
  .superRefine((input, ctx) => {
    if (!input.isAutomatic && !input.code) {
      ctx.addIssue({
        code: "custom",
        message: "code is required unless the promotion is automatic",
        path: ["code"],
      });
    }
  });

export const updatePromotionSchema = z.object({
  // An explicit null or empty string clears the code. Whether the promotion
  // is automatic is controlled separately by `isAutomatic`.
  code: z
    .string()
    .trim()
    .max(64)
    .nullable()
    .transform((value) => (value ? value.toUpperCase() : null))
    .optional(),
  isAutomatic: optionalBoolean(),
  isTaxInclusive: optionalBoolean(),
  limit: z.union([z.number().int().positive(), z.null()]).optional(),
  type: promotionTypeSchema.optional(),
  status: promotionStatusSchema.optional(),
  campaignId: z.union([idSchema, z.null()]).optional(),
  metadata: optionalMetadataSchema,
  applicationMethod: applicationMethodSchema.optional(),
  updatedAt: isoDateSchema.optional(),
});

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
export type CreateCustomerSegmentInput = z.output<
  typeof createCustomerSegmentSchema
>;
export type UpdateCustomerSegmentInput = z.output<
  typeof updateCustomerSegmentSchema
>;
export type PreviewCustomerSegmentInput = z.output<
  typeof previewCustomerSegmentSchema
>;
export type CreateSalesChannelInput = z.output<
  typeof createSalesChannelSchema
>;
export type CreateRegionInput = z.output<typeof createRegionSchema>;
export type UpdateRegionInput = z.output<typeof updateRegionSchema>;
export type CreateStoreInput = z.output<typeof createStoreSchema>;
export type UpdateStoreInput = z.output<typeof updateStoreSchema>;
export type CreateStoreLocaleInput = z.output<
  typeof createStoreLocaleSchema
>;
export type CreateTaxRegionInput = z.output<typeof createTaxRegionSchema>;
export type CreateTaxRateInput = z.output<typeof createTaxRateSchema>;
export type CreateTaxRateRuleInput = z.output<typeof createTaxRateRuleSchema>;
export type CreateCampaignInput = z.output<typeof createCampaignSchema>;
export type UpdateCampaignInput = z.output<typeof updateCampaignSchema>;
export type CreatePromotionInput = z.output<typeof createPromotionSchema>;
export type UpdatePromotionInput = z.output<typeof updatePromotionSchema>;
export type PromotionRuleInput = z.output<typeof promotionRuleCreateSchema>;
export type AddPromotionToCartInput = z.output<
  typeof addPromotionToCartSchema
>;
