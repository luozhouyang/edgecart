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
 * Catalog request schemas. Each schema validates the snake_case wire body and
 * transforms it into the camelCase input shape consumed by
 * `@edgecart/commerce-catalog`, applying the defaults the domain parsers used
 * to apply. Database-backed business rules stay in the commerce package.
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
  });

/** Update payload string: `undefined` keeps, raw `null`/`""` clear, else trimmed. */
function clearableString(maxLength?: number) {
  const normalized = z
    .string()
    .nullable()
    .optional()
    .transform((value) => {
      if (value === undefined) {
        return undefined;
      }
      if (value === null || value === "") {
        return null;
      }
      return value.trim();
    });

  if (maxLength === undefined) {
    return normalized;
  }

  return normalized.refine(
    (value) =>
      value === undefined || value === null || value.length <= maxLength,
    { message: `must be at most ${maxLength} characters` }
  );
}

const nonEmptyOptionalString = (maxLength: number, message: string) =>
  optionalString(maxLength).refine(
    (value) => value === undefined || value !== "",
    { message }
  );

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

const productOptionSchema = z
  .object({
    title: requiredString(100),
    is_exclusive: optionalBoolean(),
    values: stringArraySchema.nullable().optional(),
  })
  .transform((option) => ({
    title: option.title,
    isExclusive: option.is_exclusive ?? false,
    values: unique(option.values ?? []),
  }));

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
  allow_backorder: optionalBoolean(),
  manage_inventory: optionalBoolean(),
  hs_code: clearableString(32),
  origin_country: clearableString(2),
  mid_code: clearableString(32),
  material: clearableString(100),
  weight: z.number().finite().nullable().optional(),
  length: z.number().finite().nullable().optional(),
  height: z.number().finite().nullable().optional(),
  width: z.number().finite().nullable().optional(),
  variant_rank: z.number().optional(),
  thumbnail: clearableString(500),
  metadata: optionalMetadataSchema,
  options: variantOptionsSchema.nullable().optional(),
};

function toVariantFields(variant: {
  sku?: string | null;
  barcode?: string | null;
  ean?: string | null;
  upc?: string | null;
  allow_backorder?: boolean;
  manage_inventory?: boolean;
  hs_code?: string | null;
  origin_country?: string | null;
  mid_code?: string | null;
  material?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  variant_rank?: number;
  thumbnail?: string | null;
  metadata?: Metadata;
  options?: Record<string, string> | null;
}) {
  return {
    ...(variant.sku !== undefined ? { sku: variant.sku } : {}),
    ...(variant.barcode !== undefined ? { barcode: variant.barcode } : {}),
    ...(variant.ean !== undefined ? { ean: variant.ean } : {}),
    ...(variant.upc !== undefined ? { upc: variant.upc } : {}),
    ...(variant.allow_backorder !== undefined
      ? { allowBackorder: variant.allow_backorder }
      : {}),
    ...(variant.manage_inventory !== undefined
      ? { manageInventory: variant.manage_inventory }
      : {}),
    ...(variant.hs_code !== undefined ? { hsCode: variant.hs_code } : {}),
    ...(variant.origin_country !== undefined
      ? { originCountry: variant.origin_country }
      : {}),
    ...(variant.mid_code !== undefined ? { midCode: variant.mid_code } : {}),
    ...(variant.material !== undefined ? { material: variant.material } : {}),
    ...(variant.weight !== undefined ? { weight: variant.weight } : {}),
    ...(variant.length !== undefined ? { length: variant.length } : {}),
    ...(variant.height !== undefined ? { height: variant.height } : {}),
    ...(variant.width !== undefined ? { width: variant.width } : {}),
    ...(variant.variant_rank !== undefined
      ? { variantRank: variant.variant_rank }
      : {}),
    ...(variant.thumbnail !== undefined
      ? { thumbnail: variant.thumbnail }
      : {}),
    ...(variant.metadata !== undefined ? { metadata: variant.metadata } : {}),
    ...(variant.options !== undefined
      ? { options: variant.options ?? {} }
      : {}),
  };
}

export const variantCreateSchema = z
  .object({
    ...variantFields,
    title: requiredString(200),
  })
  .transform((variant) => ({
    title: variant.title,
    ...toVariantFields(variant),
  }));

export const variantUpdateSchema = z
  .object({
    ...variantFields,
    title: titleUpdateSchema,
  })
  .transform((variant) => ({
    ...(variant.title !== undefined ? { title: variant.title } : {}),
    ...toVariantFields(variant),
  }));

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
    is_giftcard: optionalBoolean(),
    status: productStatusSchema.optional(),
    thumbnail: optionalString(500),
    weight: optionalNumber(),
    length: optionalNumber(),
    height: optionalNumber(),
    width: optionalNumber(),
    origin_country: optionalString(2),
    hs_code: optionalString(32),
    mid_code: optionalString(32),
    material: optionalString(100),
    discountable: optionalBoolean(),
    external_id: optionalString(100),
    type_id: optionalIdSchema,
    collection_id: optionalIdSchema,
    metadata: optionalMetadataSchema,
    options: productOptionsSchema,
    variants: z.array(variantCreateSchema).nullable().optional(),
    images: z.array(productImageSchema).nullable().optional(),
    tags: productTagIdsSchema,
    category_ids: productTagIdsSchema,
    sales_channel_ids: productTagIdsSchema,
  })
  .transform((body) => ({
    title: body.title,
    ...(body.handle !== undefined ? { handle: body.handle } : {}),
    ...(body.subtitle !== undefined ? { subtitle: body.subtitle } : {}),
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    isGiftcard: body.is_giftcard ?? false,
    status: body.status ?? "draft",
    ...(body.thumbnail !== undefined ? { thumbnail: body.thumbnail } : {}),
    ...(body.weight !== undefined ? { weight: body.weight } : {}),
    ...(body.length !== undefined ? { length: body.length } : {}),
    ...(body.height !== undefined ? { height: body.height } : {}),
    ...(body.width !== undefined ? { width: body.width } : {}),
    ...(body.origin_country !== undefined
      ? { originCountry: body.origin_country }
      : {}),
    ...(body.hs_code !== undefined ? { hsCode: body.hs_code } : {}),
    ...(body.mid_code !== undefined ? { midCode: body.mid_code } : {}),
    ...(body.material !== undefined ? { material: body.material } : {}),
    discountable: body.discountable ?? true,
    ...(body.external_id !== undefined ? { externalId: body.external_id } : {}),
    ...(body.type_id !== undefined ? { typeId: body.type_id } : {}),
    ...(body.collection_id !== undefined
      ? { collectionId: body.collection_id }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    options: body.options,
    variants: (body.variants ?? []).map((variant, index) => ({
      title: variant.title,
      ...(variant.sku !== undefined
        ? { sku: variant.sku ?? undefined }
        : {}),
      ...(variant.barcode !== undefined
        ? { barcode: variant.barcode ?? undefined }
        : {}),
      ...(variant.ean !== undefined ? { ean: variant.ean ?? undefined } : {}),
      ...(variant.upc !== undefined ? { upc: variant.upc ?? undefined } : {}),
      allowBackorder: variant.allowBackorder ?? false,
      manageInventory: variant.manageInventory ?? true,
      ...(variant.hsCode !== undefined
        ? { hsCode: variant.hsCode ?? undefined }
        : {}),
      ...(variant.originCountry !== undefined
        ? { originCountry: variant.originCountry ?? undefined }
        : {}),
      ...(variant.midCode !== undefined
        ? { midCode: variant.midCode ?? undefined }
        : {}),
      ...(variant.material !== undefined
        ? { material: variant.material ?? undefined }
        : {}),
      ...(variant.weight !== undefined
        ? { weight: variant.weight ?? undefined }
        : {}),
      ...(variant.length !== undefined
        ? { length: variant.length ?? undefined }
        : {}),
      ...(variant.height !== undefined
        ? { height: variant.height ?? undefined }
        : {}),
      ...(variant.width !== undefined
        ? { width: variant.width ?? undefined }
        : {}),
      variantRank: variant.variantRank ?? index,
      ...(variant.thumbnail !== undefined
        ? { thumbnail: variant.thumbnail ?? undefined }
        : {}),
      ...(variant.metadata !== undefined
        ? { metadata: variant.metadata }
        : {}),
      options: variant.options ?? {},
    })),
    images: normalizeImages(body.images),
    tags: unique(body.tags ?? []),
    categoryIds: unique(body.category_ids ?? []),
    salesChannelIds: unique(body.sales_channel_ids ?? []),
  }));

export const updateProductSchema = z
  .object({
    title: titleUpdateSchema,
    handle: handleSchema,
    subtitle: clearableString(200),
    description: clearableString(),
    is_giftcard: optionalBoolean(),
    status: productStatusSchema.optional(),
    thumbnail: clearableString(500),
    weight: z.number().finite().nullable().optional(),
    length: z.number().finite().nullable().optional(),
    height: z.number().finite().nullable().optional(),
    width: z.number().finite().nullable().optional(),
    origin_country: clearableString(2),
    hs_code: clearableString(32),
    mid_code: clearableString(32),
    material: clearableString(100),
    discountable: optionalBoolean(),
    external_id: clearableString(100),
    type_id: clearableString(64),
    collection_id: clearableString(64),
    metadata: optionalMetadataSchema,
    // Validated for compatibility but ignored by update, like the old parser.
    options: z.array(productOptionSchema).nullable().optional(),
    variants: z.array(variantCreateSchema).nullable().optional(),
    images: z.array(productImageSchema).nullable().optional(),
    tags: productTagIdsSchema,
    category_ids: productTagIdsSchema,
    sales_channel_ids: productTagIdsSchema,
  })
  .transform((body) => ({
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.handle !== undefined ? { handle: body.handle } : {}),
    ...(body.subtitle !== undefined ? { subtitle: body.subtitle } : {}),
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.is_giftcard !== undefined
      ? { isGiftcard: body.is_giftcard }
      : {}),
    ...(body.status !== undefined ? { status: body.status } : {}),
    ...(body.thumbnail !== undefined ? { thumbnail: body.thumbnail } : {}),
    ...(body.weight !== undefined ? { weight: body.weight } : {}),
    ...(body.length !== undefined ? { length: body.length } : {}),
    ...(body.height !== undefined ? { height: body.height } : {}),
    ...(body.width !== undefined ? { width: body.width } : {}),
    ...(body.origin_country !== undefined
      ? { originCountry: body.origin_country }
      : {}),
    ...(body.hs_code !== undefined ? { hsCode: body.hs_code } : {}),
    ...(body.mid_code !== undefined ? { midCode: body.mid_code } : {}),
    ...(body.material !== undefined ? { material: body.material } : {}),
    ...(body.discountable !== undefined
      ? { discountable: body.discountable }
      : {}),
    ...(body.external_id !== undefined ? { externalId: body.external_id } : {}),
    ...(body.type_id !== undefined ? { typeId: body.type_id } : {}),
    ...(body.collection_id !== undefined
      ? { collectionId: body.collection_id }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    ...(body.images !== undefined
      ? { images: normalizeImages(body.images) }
      : {}),
    ...(body.tags !== undefined ? { tags: unique(body.tags ?? []) } : {}),
    ...(body.category_ids !== undefined
      ? { categoryIds: unique(body.category_ids ?? []) }
      : {}),
    ...(body.sales_channel_ids !== undefined
      ? { salesChannelIds: unique(body.sales_channel_ids ?? []) }
      : {}),
  }));

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export const createCategorySchema = z
  .object({
    name: requiredString(200),
    handle: handleSchema,
    description: optionalString(),
    parent_category_id: optionalIdSchema,
    is_active: optionalBoolean(),
    is_internal: optionalBoolean(),
    rank: z.number().optional(),
    external_id: optionalString(100),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    name: body.name,
    ...(body.handle !== undefined ? { handle: body.handle } : {}),
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.parent_category_id !== undefined
      ? { parentId: body.parent_category_id }
      : {}),
    isActive: body.is_active ?? true,
    isInternal: body.is_internal ?? false,
    rank: body.rank ?? 0,
    ...(body.external_id !== undefined ? { externalId: body.external_id } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const updateCategorySchema = z
  .object({
    name: nameUpdateSchema,
    handle: handleSchema,
    description: clearableString(),
    parent_category_id: clearableString(64),
    is_active: optionalBoolean(),
    is_internal: optionalBoolean(),
    rank: z.number().optional(),
    external_id: clearableString(100),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.handle !== undefined ? { handle: body.handle } : {}),
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.parent_category_id !== undefined
      ? { parentId: body.parent_category_id }
      : {}),
    ...(body.is_active !== undefined ? { isActive: body.is_active } : {}),
    ...(body.is_internal !== undefined
      ? { isInternal: body.is_internal }
      : {}),
    ...(body.rank !== undefined ? { rank: body.rank } : {}),
    ...(body.external_id !== undefined ? { externalId: body.external_id } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

export const createCollectionSchema = z
  .object({
    title: requiredString(200),
    handle: handleSchema,
    external_id: optionalString(100),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    title: body.title,
    ...(body.handle !== undefined ? { handle: body.handle } : {}),
    ...(body.external_id !== undefined ? { externalId: body.external_id } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const updateCollectionSchema = z
  .object({
    title: titleUpdateSchema,
    handle: handleSchema,
    external_id: clearableString(100),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.handle !== undefined ? { handle: body.handle } : {}),
    ...(body.external_id !== undefined ? { externalId: body.external_id } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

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
    entity_type: translationEntityTypeSchema,
    entity_id: idSchema,
    locale: requiredString(20),
    translations: translationValuesSchema,
  })
  .superRefine((body, ctx) => {
    const allowed = TRANSLATION_ALLOWED_FIELDS[body.entity_type];
    for (const field of Object.keys(body.translations)) {
      if (!allowed.includes(field)) {
        ctx.addIssue({
          code: "custom",
          path: ["translations", field],
          message: `Unsupported translation field "${field}" for ${body.entity_type}; allowed: ${allowed.join(", ")}`,
        });
      }
    }
  })
  .transform((body) => ({
    entityType: body.entity_type,
    entityId: body.entity_id,
    locale: body.locale,
    translations: body.translations,
  }));

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

const optionalQuantitySchema = () => z.number().int().min(0).optional();

const inventoryLevelCreateSchema = z.object({
  location_id: idSchema,
  stocked_quantity: optionalQuantitySchema(),
  incoming_quantity: optionalQuantitySchema(),
});

export const createInventoryItemSchema = z
  .object({
    sku: optionalString(100),
    origin_country: optionalString(2),
    hs_code: optionalString(32),
    mid_code: optionalString(32),
    material: optionalString(100),
    unit_of_measure: optionalString(32),
    weight: optionalNumber(),
    length: optionalNumber(),
    height: optionalNumber(),
    width: optionalNumber(),
    requires_shipping: optionalBoolean(),
    description: optionalString(),
    title: optionalString(200),
    thumbnail: optionalString(500),
    metadata: optionalMetadataSchema,
    location_levels: z
      .array(inventoryLevelCreateSchema)
      .nullable()
      .optional(),
  })
  .transform((body) => ({
    ...(body.sku !== undefined ? { sku: body.sku } : {}),
    ...(body.origin_country !== undefined
      ? { originCountry: body.origin_country.toUpperCase() }
      : {}),
    ...(body.hs_code !== undefined ? { hsCode: body.hs_code } : {}),
    ...(body.mid_code !== undefined ? { midCode: body.mid_code } : {}),
    ...(body.material !== undefined ? { material: body.material } : {}),
    ...(body.unit_of_measure !== undefined
      ? { unitOfMeasure: body.unit_of_measure }
      : {}),
    ...(body.weight !== undefined ? { weight: body.weight } : {}),
    ...(body.length !== undefined ? { length: body.length } : {}),
    ...(body.height !== undefined ? { height: body.height } : {}),
    ...(body.width !== undefined ? { width: body.width } : {}),
    requiresShipping: body.requires_shipping ?? true,
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.thumbnail !== undefined ? { thumbnail: body.thumbnail } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    levels: (body.location_levels ?? []).map((level) => ({
      locationId: level.location_id,
      ...(level.stocked_quantity !== undefined
        ? { stockedQuantity: level.stocked_quantity }
        : {}),
      ...(level.incoming_quantity !== undefined
        ? { incomingQuantity: level.incoming_quantity }
        : {}),
    })),
  }));

export const updateInventoryItemSchema = z
  .object({
    sku: clearableString(100),
    origin_country: clearableString(2),
    hs_code: clearableString(32),
    mid_code: clearableString(32),
    material: clearableString(100),
    unit_of_measure: clearableString(32),
    weight: z.number().finite().nullable().optional(),
    length: z.number().finite().nullable().optional(),
    height: z.number().finite().nullable().optional(),
    width: z.number().finite().nullable().optional(),
    requires_shipping: optionalBoolean(),
    description: clearableString(),
    title: clearableString(200),
    thumbnail: clearableString(500),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    ...(body.sku !== undefined ? { sku: body.sku } : {}),
    ...(body.origin_country !== undefined
      ? { originCountry: body.origin_country }
      : {}),
    ...(body.hs_code !== undefined ? { hsCode: body.hs_code } : {}),
    ...(body.mid_code !== undefined ? { midCode: body.mid_code } : {}),
    ...(body.material !== undefined ? { material: body.material } : {}),
    ...(body.unit_of_measure !== undefined
      ? { unitOfMeasure: body.unit_of_measure }
      : {}),
    ...(body.weight !== undefined ? { weight: body.weight } : {}),
    ...(body.length !== undefined ? { length: body.length } : {}),
    ...(body.height !== undefined ? { height: body.height } : {}),
    ...(body.width !== undefined ? { width: body.width } : {}),
    ...(body.requires_shipping !== undefined
      ? { requiresShipping: body.requires_shipping }
      : {}),
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.thumbnail !== undefined ? { thumbnail: body.thumbnail } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const inventoryLevelSchema = z
  .object({
    location_id: idSchema,
    stocked_quantity: optionalQuantitySchema(),
    reserved_quantity: optionalQuantitySchema(),
    incoming_quantity: optionalQuantitySchema(),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    locationId: body.location_id,
    ...(body.stocked_quantity !== undefined
      ? { stockedQuantity: body.stocked_quantity }
      : {}),
    ...(body.reserved_quantity !== undefined
      ? { reservedQuantity: body.reserved_quantity }
      : {}),
    ...(body.incoming_quantity !== undefined
      ? { incomingQuantity: body.incoming_quantity }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const createReservationSchema = z
  .object({
    inventory_item_id: idSchema,
    location_id: idSchema,
    quantity: z.number().int().min(1),
    line_item_id: optionalIdSchema,
    allow_backorder: optionalBoolean(),
    raw_quantity: metadataSchema.optional(),
    external_id: optionalString(100),
    description: optionalString(),
    created_by: optionalIdSchema,
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    inventoryItemId: body.inventory_item_id,
    locationId: body.location_id,
    quantity: body.quantity,
    ...(body.line_item_id !== undefined
      ? { lineItemId: body.line_item_id }
      : {}),
    allowBackorder: body.allow_backorder ?? false,
    ...(body.raw_quantity !== undefined
      ? { rawQuantity: body.raw_quantity }
      : {}),
    ...(body.external_id !== undefined ? { externalId: body.external_id } : {}),
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.created_by !== undefined ? { createdBy: body.created_by } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const variantInventoryLinkSchema = z
  .object({
    inventory_item_id: idSchema,
    required_quantity: z.number().int().min(1).optional(),
  })
  .transform((body) => ({
    inventoryItemId: body.inventory_item_id,
    requiredQuantity: body.required_quantity ?? 1,
  }));

// ---------------------------------------------------------------------------
// Stock locations
// ---------------------------------------------------------------------------

const stockLocationAddressSchema = z
  .object({
    company: optionalString(200),
    address_1: optionalString(500),
    address_2: optionalString(500),
    city: optionalString(100),
    country_code: optionalString(2),
    province: optionalString(100),
    postal_code: optionalString(32),
    phone: optionalString(32),
  })
  .transform((address) => ({
    ...(address.company !== undefined && address.company !== ""
      ? { company: address.company }
      : {}),
    ...(address.address_1 !== undefined && address.address_1 !== ""
      ? { address1: address.address_1 }
      : {}),
    ...(address.address_2 !== undefined && address.address_2 !== ""
      ? { address2: address.address_2 }
      : {}),
    ...(address.city !== undefined && address.city !== ""
      ? { city: address.city }
      : {}),
    ...(address.country_code !== undefined && address.country_code !== ""
      ? { countryCode: address.country_code.toUpperCase() }
      : {}),
    ...(address.province !== undefined && address.province !== ""
      ? { province: address.province }
      : {}),
    ...(address.postal_code !== undefined && address.postal_code !== ""
      ? { postalCode: address.postal_code }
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
  .transform((body) => ({
    name: body.name,
    ...(body.address !== undefined && body.address !== null
      ? { address: body.address }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

export const updateStockLocationSchema = z
  .object({
    name: nameUpdateSchema,
    address: stockLocationAddressSchema.nullable().optional(),
    metadata: optionalMetadataSchema,
  })
  .transform((body) => ({
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.address !== undefined ? { address: body.address } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
  }));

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

const priceRuleSchema = z
  .object({
    attribute: supportedRuleAttributeSchema,
    value: requiredString(200),
    operator: z.enum(PRICE_RULE_OPERATORS).optional(),
    priority: z.number().int().min(0).optional(),
  })
  .transform((rule) => ({
    attribute: rule.attribute,
    value: rule.value,
    operator: rule.operator ?? "eq",
    priority: rule.priority ?? 0,
  }));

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
    currency_code: z.union([z.string(), z.array(z.string())]).optional(),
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

const priceListRulesSchema = z
  .union([z.array(priceListRuleSchema), priceListRulesObjectSchema])
  .nullable()
  .optional();

export const createPriceSchema = z
  .object({
    currency_code: requiredString(3),
    amount: z.number().int().min(0),
    title: optionalString(200),
    price_list_id: optionalIdSchema,
    min_quantity: z.number().int().min(0).optional(),
    max_quantity: z.number().int().min(0).optional(),
    rules: z.array(priceRuleSchema).nullable().optional(),
  })
  .refine(
    (body) =>
      body.min_quantity === undefined ||
      body.max_quantity === undefined ||
      body.max_quantity >= body.min_quantity,
    { message: "max_quantity must be greater than or equal to min_quantity" }
  )
  .transform((body) => ({
    currencyCode: body.currency_code.toLowerCase(),
    amount: body.amount,
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.price_list_id !== undefined
      ? { priceListId: body.price_list_id }
      : {}),
    ...(body.min_quantity !== undefined
      ? { minQuantity: body.min_quantity }
      : {}),
    ...(body.max_quantity !== undefined
      ? { maxQuantity: body.max_quantity }
      : {}),
    rules: body.rules ?? [],
  }));

export const updatePriceSchema = z
  .object({
    currency_code: optionalString(3),
    amount: z.number().int().min(0).optional(),
    title: clearableString(200),
    price_list_id: clearableString(64),
    min_quantity: z.number().int().min(0).nullable().optional(),
    max_quantity: z.number().int().min(0).nullable().optional(),
    rules: z.array(priceRuleSchema).nullable().optional(),
  })
  .transform((body) => ({
    ...(body.currency_code !== undefined
      ? { currencyCode: body.currency_code.toLowerCase() }
      : {}),
    ...(body.amount !== undefined ? { amount: body.amount } : {}),
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.price_list_id !== undefined
      ? { priceListId: body.price_list_id }
      : {}),
    ...(body.min_quantity !== undefined
      ? { minQuantity: body.min_quantity }
      : {}),
    ...(body.max_quantity !== undefined
      ? { maxQuantity: body.max_quantity }
      : {}),
    ...(body.rules !== undefined ? { rules: body.rules ?? [] } : {}),
  }));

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
  );

export const createPriceListSchema = z
  .object({
    title: requiredString(200),
    description: optionalString(),
    status: priceListStatusSchema.optional(),
    type: priceListTypeSchema.optional(),
    starts_at: isoDateInputSchema.optional(),
    ends_at: isoDateInputSchema.optional(),
    metadata: optionalMetadataSchema,
    rules: priceListRulesSchema,
  })
  .transform((body) => ({
    title: body.title,
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    status: body.status ?? "draft",
    type: body.type ?? "sale",
    ...(body.starts_at !== undefined
      ? { startsAt: new Date(body.starts_at) }
      : {}),
    ...(body.ends_at !== undefined
      ? { endsAt: new Date(body.ends_at) }
      : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    rules: body.rules ?? [],
  }));

export const updatePriceListSchema = z
  .object({
    title: titleUpdateSchema,
    description: clearableString(),
    status: priceListStatusSchema.optional(),
    type: priceListTypeSchema.optional(),
    starts_at: updatePriceListDateSchema,
    ends_at: updatePriceListDateSchema,
    metadata: optionalMetadataSchema,
    rules: priceListRulesSchema,
  })
  .transform((body) => ({
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.status !== undefined ? { status: body.status } : {}),
    ...(body.type !== undefined ? { type: body.type } : {}),
    ...(body.starts_at !== undefined ? { startsAt: body.starts_at } : {}),
    ...(body.ends_at !== undefined ? { endsAt: body.ends_at } : {}),
    ...(body.metadata !== undefined ? { metadata: body.metadata } : {}),
    ...(body.rules !== undefined ? { rules: body.rules ?? [] } : {}),
  }));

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
