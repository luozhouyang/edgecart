import { z } from "zod";
import {
  PRICE_LIST_STATUSES,
  PRICE_LIST_TYPES,
  PRICE_RULE_OPERATORS,
  PRODUCT_STATUSES,
  TRANSLATION_ENTITY_TYPES,
} from "@edgecart/contract";
import type { Metadata, TranslationEntityType } from "@edgecart/contract";
import {
  idSchema,
  isoDateSchema,
  metadataSchema,
  optionalBoolean,
  optionalIdSchema,
  optionalMetadataSchema,
  optionalNumber,
  optionalString,
  requiredString,
  stringArraySchema,
} from "./common";

/**
 * Catalog request schemas. Each schema validates the camelCase wire body and
 * applies the defaults and static normalization the domain parsers used to
 * apply. Database-backed business rules stay in the commerce package.
 */

function unique<T>(values: T[]): T[] {
  return Array.from(new Set(values));
}

/**
 * Normalizes a merchant-supplied handle exactly like the domain parser did:
 * ASCII slug, lowercase, dash-separated, at most 64 characters.
 */
function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[^\x00-\x7F]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

const handleSchema = optionalString(80)
  .transform((value) => (value === undefined ? undefined : slugify(value)))
  .refine((value) => value === undefined || value.length > 0, {
    message: "handle must contain at least one letter or number",
  })
  .optional();

/** Update payload string: `undefined` keeps, raw `null`/`""` clear, else trimmed. */
function clearableString(maxLength?: number) {
  const normalized = z
    .string()
    .nullable()
    .transform((value) => {
      if (value === null || value === "") {
        return null;
      }
      return value.trim();
    })
    .optional();

  if (maxLength === undefined) {
    return normalized;
  }

  return normalized
    .refine(
      (value) =>
        value === undefined || value === null || value.length <= maxLength,
      { message: `must be at most ${maxLength} characters` }
    )
    .optional();
}

const nonEmptyOptionalString = (maxLength: number, message: string) =>
  optionalString(maxLength)
    .refine((value) => value === undefined || value !== "", { message })
    .optional();

const titleUpdateSchema = nonEmptyOptionalString(
  200,
  "title must be a non-empty string"
);
const nameUpdateSchema = nonEmptyOptionalString(
  200,
  "name must be a non-empty string"
);

const productStatusSchema = z.enum(PRODUCT_STATUSES);

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

const productOptionSchema = z.object({
  title: requiredString(100),
  isExclusive: z.boolean().default(false),
  values: stringArraySchema
    .nullable()
    .optional()
    .transform((values) => unique(values ?? [])),
});

const productOptionsSchema = z
  .array(productOptionSchema)
  .nullable()
  .optional()
  .superRefine((options, ctx) => {
    if (!options) {
      return;
    }
    const seen = new Set<string>();
    options.forEach((option, index) => {
      const key = option.title.toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "title"],
          message: `Duplicate product option "${option.title}"`,
        });
      }
      seen.add(key);
    });
  })
  .transform((options) => options ?? []);

const variantOptionsSchema = z.record(
  z.string(),
  z.string().trim().min(1)
);

const variantFields = {
  sku: clearableString(100),
  barcode: clearableString(100),
  ean: clearableString(100),
  upc: clearableString(100),
  allowBackorder: optionalBoolean(),
  manageInventory: optionalBoolean(),
  hsCode: clearableString(32),
  originCountry: clearableString(2),
  midCode: clearableString(32),
  material: clearableString(100),
  weight: z.number().nullable().optional(),
  length: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
  width: z.number().nullable().optional(),
  variantRank: z.number().optional(),
  thumbnail: clearableString(500),
  metadata: optionalMetadataSchema,
  options: variantOptionsSchema.nullable().optional(),
};

export const variantCreateSchema = z
  .object({
    ...variantFields,
    title: requiredString(200),
  })
  .transform((variant) => ({
    ...variant,
    allowBackorder: variant.allowBackorder ?? false,
    manageInventory: variant.manageInventory ?? true,
    options: variant.options ?? {},
  }));

export const variantUpdateSchema = z.object({
  ...variantFields,
  title: titleUpdateSchema,
});

const productImageSchema = z.union([
  z.string().trim().min(1),
  z.object({
    url: requiredString(500),
    rank: z.number().optional(),
  }),
]);

function normalizeImages(
  images: (string | { url: string; rank?: number })[] | null | undefined
): { url: string; rank: number }[] {
  return (images ?? []).map((image, index) =>
    typeof image === "string"
      ? { url: image, rank: index }
      : { url: image.url, rank: image.rank ?? index }
  );
}

const productTagIdsSchema = stringArraySchema.nullable().optional();

export const createProductSchema = z
  .object({
    title: requiredString(200),
    handle: handleSchema,
    subtitle: optionalString(200),
    description: optionalString(),
    isGiftcard: z.boolean().default(false),
    status: productStatusSchema.default("draft"),
    thumbnail: optionalString(500),
    weight: optionalNumber(),
    length: optionalNumber(),
    height: optionalNumber(),
    width: optionalNumber(),
    originCountry: optionalString(2),
    hsCode: optionalString(32),
    midCode: optionalString(32),
    material: optionalString(100),
    discountable: z.boolean().default(true),
    externalId: optionalString(100),
    typeId: optionalIdSchema,
    collectionId: optionalIdSchema,
    metadata: optionalMetadataSchema,
    options: productOptionsSchema,
    variants: z
      .array(variantCreateSchema)
      .nullable()
      .optional()
      .transform((variants) => variants ?? []),
    images: z.array(productImageSchema).nullable().optional(),
    tags: productTagIdsSchema.transform((tags) => unique(tags ?? [])),
    categoryIds: productTagIdsSchema.transform((ids) => unique(ids ?? [])),
    salesChannelIds: productTagIdsSchema.transform((ids) => unique(ids ?? [])),
  })
  .transform((body) => ({
    ...body,
    variants: body.variants.map((variant, index) => ({
      ...variant,
      variantRank: variant.variantRank ?? index,
    })),
    images: normalizeImages(body.images),
  }));

export const updateProductSchema = z.object({
  title: titleUpdateSchema,
  handle: handleSchema,
  subtitle: clearableString(200),
  description: clearableString(),
  isGiftcard: optionalBoolean(),
  status: productStatusSchema.optional(),
  thumbnail: clearableString(500),
  weight: z.number().nullable().optional(),
  length: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
  width: z.number().nullable().optional(),
  originCountry: clearableString(2),
  hsCode: clearableString(32),
  midCode: clearableString(32),
  material: clearableString(100),
  discountable: optionalBoolean(),
  externalId: clearableString(100),
  typeId: clearableString(64),
  collectionId: clearableString(64),
  metadata: optionalMetadataSchema,
  // Accepted for compatibility but ignored by update, like the old parser.
  options: z.array(productOptionSchema).nullable().optional(),
  variants: z.array(variantCreateSchema).nullable().optional(),
  images: z
    .array(productImageSchema)
    .nullable()
    .optional()
    .transform((images) =>
      images === undefined ? undefined : normalizeImages(images)
    )
    .optional(),
  tags: productTagIdsSchema
    .transform((tags) => (tags === undefined ? undefined : unique(tags ?? [])))
    .optional(),
  categoryIds: productTagIdsSchema
    .transform((ids) => (ids === undefined ? undefined : unique(ids ?? [])))
    .optional(),
  salesChannelIds: productTagIdsSchema
    .transform((ids) => (ids === undefined ? undefined : unique(ids ?? [])))
    .optional(),
});

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export const createCategorySchema = z
  .object({
    name: requiredString(200),
    handle: handleSchema,
    description: optionalString(),
    parentCategoryId: optionalIdSchema,
    isActive: z.boolean().default(true),
    isInternal: z.boolean().default(false),
    rank: z.number().default(0),
    externalId: optionalString(100),
    metadata: optionalMetadataSchema,
  })
  .transform(({ parentCategoryId, ...body }) => ({
    ...body,
    ...(parentCategoryId !== undefined ? { parentId: parentCategoryId } : {}),
  }));

export const updateCategorySchema = z
  .object({
    name: nameUpdateSchema,
    handle: handleSchema,
    description: clearableString(),
    parentCategoryId: clearableString(64),
    isActive: optionalBoolean(),
    isInternal: optionalBoolean(),
    rank: z.number().optional(),
    externalId: clearableString(100),
    metadata: optionalMetadataSchema,
    updatedAt: isoDateSchema.optional(),
  })
  .transform(({ parentCategoryId, ...body }) => ({
    ...body,
    ...(parentCategoryId !== undefined ? { parentId: parentCategoryId } : {}),
  }));

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

export const createCollectionSchema = z.object({
  title: requiredString(200),
  handle: handleSchema,
  externalId: optionalString(100),
  metadata: optionalMetadataSchema,
});

export const updateCollectionSchema = z.object({
  title: titleUpdateSchema,
  handle: handleSchema,
  externalId: clearableString(100),
  metadata: optionalMetadataSchema,
  updatedAt: isoDateSchema.optional(),
});

// ---------------------------------------------------------------------------
// Translations
// ---------------------------------------------------------------------------

const translationEntityTypeSchema = z.enum(TRANSLATION_ENTITY_TYPES);

const translationValuesSchema = z
  .object({
    title: z.string().optional(),
    subtitle: z.string().optional(),
    description: z.string().optional(),
    handle: z.string().optional(),
    name: z.string().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "translations must contain at least one field",
  });

const TRANSLATION_ALLOWED_FIELDS: Record<
  TranslationEntityType,
  readonly string[]
> = {
  product: ["title", "subtitle", "description", "handle"],
  product_variant: ["title"],
  product_collection: ["title", "handle"],
  product_category: ["name", "description", "handle"],
};

export const translationSchema = z
  .object({
    entityType: translationEntityTypeSchema,
    entityId: idSchema,
    locale: requiredString(20),
    translations: translationValuesSchema,
  })
  .superRefine((body, ctx) => {
    const allowed = TRANSLATION_ALLOWED_FIELDS[body.entityType];
    for (const field of Object.keys(body.translations)) {
      if (!allowed.includes(field)) {
        ctx.addIssue({
          code: "custom",
          path: ["translations", field],
          message: `Unsupported translation field "${field}" for ${body.entityType}; allowed: ${allowed.join(", ")}`,
        });
      }
    }
  });

// ---------------------------------------------------------------------------
// Search administration
// ---------------------------------------------------------------------------

export const searchRebuildSchema = z
  .object({
    locale: requiredString(20).optional(),
  })
  .strict();

export type SearchRebuildInput = z.output<typeof searchRebuildSchema>;

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

const optionalQuantitySchema = () => z.number().int().min(0).optional();

const inventoryLevelCreateSchema = z.object({
  locationId: idSchema,
  stockedQuantity: optionalQuantitySchema(),
  incomingQuantity: optionalQuantitySchema(),
});

export const createInventoryItemSchema = z
  .object({
    sku: optionalString(100),
    originCountry: optionalString(2)
      .transform((value) => value?.toUpperCase())
      .optional(),
    hsCode: optionalString(32),
    midCode: optionalString(32),
    material: optionalString(100),
    unitOfMeasure: optionalString(32),
    weight: optionalNumber(),
    length: optionalNumber(),
    height: optionalNumber(),
    width: optionalNumber(),
    requiresShipping: z.boolean().default(true),
    description: optionalString(),
    title: optionalString(200),
    thumbnail: optionalString(500),
    metadata: optionalMetadataSchema,
    locationLevels: z
      .array(inventoryLevelCreateSchema)
      .nullable()
      .optional(),
  })
  .transform(({ locationLevels, ...body }) => ({
    ...body,
    levels: locationLevels ?? [],
  }));

export const updateInventoryItemSchema = z.object({
  sku: clearableString(100),
  originCountry: clearableString(2),
  hsCode: clearableString(32),
  midCode: clearableString(32),
  material: clearableString(100),
  unitOfMeasure: clearableString(32),
  weight: z.number().nullable().optional(),
  length: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
  width: z.number().nullable().optional(),
  requiresShipping: optionalBoolean(),
  description: clearableString(),
  title: clearableString(200),
  thumbnail: clearableString(500),
  metadata: optionalMetadataSchema,
});

export const inventoryLevelSchema = z.object({
  locationId: idSchema,
  stockedQuantity: optionalQuantitySchema(),
  reservedQuantity: optionalQuantitySchema(),
  incomingQuantity: optionalQuantitySchema(),
  metadata: optionalMetadataSchema,
});

/** Relative stock change; the sign carries the direction. */
export const adjustInventoryLevelSchema = z.object({
  delta: z
    .number()
    .int()
    .refine((value) => value !== 0, {
      message: "delta must be a non-zero integer",
    }),
});

export const createReservationSchema = z.object({
  inventoryItemId: idSchema,
  locationId: idSchema,
  quantity: z.number().int().min(1),
  lineItemId: optionalIdSchema,
  allowBackorder: z.boolean().default(false),
  rawQuantity: metadataSchema.optional(),
  externalId: optionalString(100),
  description: optionalString(),
  createdBy: optionalIdSchema,
  metadata: optionalMetadataSchema,
});

export const variantInventoryLinkSchema = z.object({
  inventoryItemId: idSchema,
  requiredQuantity: z.number().int().min(1).default(1),
});

// ---------------------------------------------------------------------------
// Stock locations
// ---------------------------------------------------------------------------

const stockLocationAddressSchema = z
  .object({
    company: optionalString(200),
    address1: optionalString(500),
    address2: optionalString(500),
    city: optionalString(100),
    countryCode: optionalString(2),
    province: optionalString(100),
    postalCode: optionalString(32),
    phone: optionalString(32),
  })
  .transform((address) => ({
    ...(address.company !== undefined && address.company !== ""
      ? { company: address.company }
      : {}),
    ...(address.address1 !== undefined && address.address1 !== ""
      ? { address1: address.address1 }
      : {}),
    ...(address.address2 !== undefined && address.address2 !== ""
      ? { address2: address.address2 }
      : {}),
    ...(address.city !== undefined && address.city !== ""
      ? { city: address.city }
      : {}),
    ...(address.countryCode !== undefined && address.countryCode !== ""
      ? { countryCode: address.countryCode.toUpperCase() }
      : {}),
    ...(address.province !== undefined && address.province !== ""
      ? { province: address.province }
      : {}),
    ...(address.postalCode !== undefined && address.postalCode !== ""
      ? { postalCode: address.postalCode }
      : {}),
    ...(address.phone !== undefined && address.phone !== ""
      ? { phone: address.phone }
      : {}),
  }));

export const createStockLocationSchema = z
  .object({
    name: requiredString(200),
    address: stockLocationAddressSchema.nullable().optional(),
    metadata: optionalMetadataSchema,
  })
  .transform(({ address, ...body }) => ({
    ...body,
    ...(address ? { address } : {}),
  }));

export const updateStockLocationSchema = z.object({
  name: nameUpdateSchema,
  address: stockLocationAddressSchema.nullable().optional(),
  metadata: optionalMetadataSchema,
});

// ---------------------------------------------------------------------------
// Pricing
// ---------------------------------------------------------------------------

/**
 * Attributes supported by Medusa-compatible price rules. Unknown attributes
 * fail closed so a stored rule can never widen eligibility by accident.
 */
const SUPPORTED_RULE_ATTRIBUTE_LIST = [
  "region.id",
  "currency_code",
  "customer.groups.id",
  "customer.id",
] as const;

const SUPPORTED_RULE_ATTRIBUTES: ReadonlySet<string> = new Set(
  SUPPORTED_RULE_ATTRIBUTE_LIST
);

const supportedRuleAttributeSchema = requiredString(100).refine(
  (attribute) => SUPPORTED_RULE_ATTRIBUTES.has(attribute),
  {
    message: `Unsupported rule attribute. Supported attributes: ${SUPPORTED_RULE_ATTRIBUTE_LIST.join(", ")}`,
  }
);

const priceRuleSchema = z.object({
  attribute: supportedRuleAttributeSchema,
  value: requiredString(200),
  operator: z.enum(PRICE_RULE_OPERATORS).default("eq"),
  priority: z.number().int().min(0).default(0),
});

const priceListRuleSchema = z
  .object({
    attribute: supportedRuleAttributeSchema,
    value: z.union([requiredString(200), z.array(requiredString(200))]),
  })
  .transform((rule) => ({
    attribute: rule.attribute,
    value: typeof rule.value === "string" ? [rule.value] : rule.value,
  }));

const priceListRulesObjectSchema = z
  .object({
    "region.id": z.union([z.string(), z.array(z.string())]).optional(),
    "currency_code": z.union([z.string(), z.array(z.string())]).optional(),
    "customer.id": z.union([z.string(), z.array(z.string())]).optional(),
    "customer.groups.id": z
      .union([z.string(), z.array(z.string())])
      .optional(),
  })
  .strict()
  .transform((rules) => {
    const result: { attribute: string; value: string[] }[] = [];
    for (const [attribute, raw] of Object.entries(rules)) {
      if (raw === undefined) {
        continue;
      }
      result.push({
        attribute,
        value: typeof raw === "string" ? [raw] : raw,
      });
    }
    return result;
  });

const priceListRulesSchema = z.union([
  z.array(priceListRuleSchema),
  priceListRulesObjectSchema,
]);

const createPriceListRulesSchema = priceListRulesSchema
  .nullable()
  .optional()
  .transform((rules) => rules ?? []);

const updatePriceListRulesSchema = priceListRulesSchema
  .nullable()
  .optional()
  .transform((rules) => (rules === undefined ? undefined : rules ?? []))
  .optional();

export const createPriceSchema = z
  .object({
    currencyCode: requiredString(3).toLowerCase(),
    amount: z.number().int().min(0),
    title: optionalString(200),
    priceListId: optionalIdSchema,
    minQuantity: z.number().int().min(0).optional(),
    maxQuantity: z.number().int().min(0).optional(),
    rules: z
      .array(priceRuleSchema)
      .nullable()
      .optional()
      .transform((rules) => rules ?? []),
  })
  .refine(
    (body) =>
      body.minQuantity === undefined ||
      body.maxQuantity === undefined ||
      body.maxQuantity >= body.minQuantity,
    { message: "maxQuantity must be greater than or equal to minQuantity" }
  );

export const updatePriceSchema = z.object({
  currencyCode: optionalString(3)
    .transform((value) => value?.toLowerCase())
    .optional(),
  amount: z.number().int().min(0).optional(),
  title: clearableString(200),
  priceListId: clearableString(64),
  minQuantity: z.number().int().min(0).nullable().optional(),
  maxQuantity: z.number().int().min(0).nullable().optional(),
  rules: z
    .array(priceRuleSchema)
    .nullable()
    .optional()
    .transform((rules) => (rules === undefined ? undefined : rules ?? []))
    .optional(),
});

const priceListStatusSchema = z.enum(PRICE_LIST_STATUSES);
const priceListTypeSchema = z.enum(PRICE_LIST_TYPES);

const isoDateInputSchema = z.string().trim().pipe(isoDateSchema);

const updatePriceListDateSchema = z
  .union([isoDateInputSchema, z.literal("")])
  .nullable()
  .optional()
  .transform((value) =>
    value === undefined
      ? undefined
      : value === null || value === ""
        ? null
        : new Date(value)
  )
  .optional();

export const createPriceListSchema = z.object({
  title: requiredString(200),
  description: optionalString(),
  status: priceListStatusSchema.default("draft"),
  type: priceListTypeSchema.default("sale"),
  startsAt: isoDateInputSchema
    .optional()
    .transform((value) => (value ? new Date(value) : undefined))
    .optional(),
  endsAt: isoDateInputSchema
    .optional()
    .transform((value) => (value ? new Date(value) : undefined))
    .optional(),
  metadata: optionalMetadataSchema,
  rules: createPriceListRulesSchema,
});

export const updatePriceListSchema = z.object({
  title: titleUpdateSchema,
  description: clearableString(),
  status: priceListStatusSchema.optional(),
  type: priceListTypeSchema.optional(),
  startsAt: updatePriceListDateSchema,
  endsAt: updatePriceListDateSchema,
  metadata: optionalMetadataSchema,
  rules: updatePriceListRulesSchema,
});

// ---------------------------------------------------------------------------
// Input types consumed by @edgecart/commerce-catalog
// ---------------------------------------------------------------------------

export type CreateProductInput = z.output<typeof createProductSchema>;
export type UpdateProductInput = z.output<typeof updateProductSchema>;
export type VariantInput = z.output<typeof variantCreateSchema>;
export type VariantUpdateInput = z.output<typeof variantUpdateSchema>;

export type CreateCategoryInput = z.output<typeof createCategorySchema>;
export type UpdateCategoryInput = z.output<typeof updateCategorySchema>;

export type CreateCollectionInput = z.output<typeof createCollectionSchema>;
export type UpdateCollectionInput = z.output<typeof updateCollectionSchema>;

export type TranslationInput = z.output<typeof translationSchema>;

export type CreatePriceInput = z.output<typeof createPriceSchema>;
export type UpdatePriceInput = z.output<typeof updatePriceSchema>;
export type CreatePriceListInput = z.output<typeof createPriceListSchema>;
export type UpdatePriceListInput = z.output<typeof updatePriceListSchema>;

export type CreateInventoryItemInput = z.output<
  typeof createInventoryItemSchema
>;
export type UpdateInventoryItemInput = z.output<
  typeof updateInventoryItemSchema
>;
export type InventoryLevelInput = z.output<typeof inventoryLevelSchema>;
export type AdjustInventoryLevelInput = z.output<
  typeof adjustInventoryLevelSchema
>;
export type CreateReservationInput = z.output<
  typeof createReservationSchema
>;
export type VariantInventoryLinkInput = z.output<
  typeof variantInventoryLinkSchema
>;

export type AddressInput = z.output<typeof stockLocationAddressSchema>;
export type CreateStockLocationInput = z.output<
  typeof createStockLocationSchema
>;
export type UpdateStockLocationInput = z.output<
  typeof updateStockLocationSchema
>;
