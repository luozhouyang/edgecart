import {
  slugify,
  product,
  CommerceError,
  newId,
  productType,
  productCollection,
  inChunks,
  productCategory,
  salesChannel,
  productTag,
  ID_PREFIX,
  requiredString,
  optionalString,
  optionalEnum,
  PRODUCT_STATUSES,
  optionalBoolean,
  optionalNumber,
  optionalMetadata,
} from "@edgecart/commerce-core";
import type {
  Metadata,
  ProductStatus,
  CommerceDatabase,
} from "@edgecart/commerce-core";
import { and, eq, isNull, inArray } from "drizzle-orm";
import { unique } from "./_shared";
import { assertRequestObject } from "../_request";

export interface ParsedOption {
  title: string;
  isExclusive: boolean;
  values: string[];
}

export interface ParsedVariant {
  title: string;
  sku?: string;
  barcode?: string;
  ean?: string;
  upc?: string;
  allowBackorder: boolean;
  manageInventory: boolean;
  hsCode?: string;
  originCountry?: string;
  midCode?: string;
  material?: string;
  weight?: number;
  length?: number;
  height?: number;
  width?: number;
  variantRank: number;
  thumbnail?: string;
  metadata?: Metadata;
  /** option title -> option value */
  options: Record<string, string>;
}

export interface ParsedImage {
  url: string;
  rank: number;
}

/** API body of `POST /products`. All fields are untrusted and optional. */
export interface CreateProductRequest {
  title?: string;
  handle?: string;
  subtitle?: string;
  description?: string;
  is_giftcard?: boolean;
  status?: ProductStatus;
  thumbnail?: string;
  weight?: number;
  length?: number;
  height?: number;
  width?: number;
  origin_country?: string;
  hs_code?: string;
  mid_code?: string;
  material?: string;
  discountable?: boolean;
  external_id?: string;
  type_id?: string;
  collection_id?: string;
  metadata?: Metadata;
  options?: ProductOptionRequest[] | null;
  variants?: VariantRequest[] | null;
  images?: (string | ProductImageRequest)[] | null;
  tags?: string[] | null;
  category_ids?: string[] | null;
  sales_channel_ids?: string[] | null;
}

/** API body of `POST /products/:id`. All fields are untrusted and optional. */
export interface UpdateProductRequest {
  title?: string;
  handle?: string;
  subtitle?: string | null;
  description?: string | null;
  is_giftcard?: boolean;
  status?: ProductStatus;
  thumbnail?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  origin_country?: string | null;
  hs_code?: string | null;
  mid_code?: string | null;
  material?: string | null;
  discountable?: boolean;
  external_id?: string | null;
  type_id?: string | null;
  collection_id?: string | null;
  metadata?: Metadata;
  images?: (string | ProductImageRequest)[] | null;
  tags?: string[] | null;
  category_ids?: string[] | null;
  sales_channel_ids?: string[] | null;
}

/** One entry of the nested `options` array on product create. */
export interface ProductOptionRequest {
  title?: string;
  is_exclusive?: boolean;
  values?: string[] | null;
}

/** One entry of the nested `images` array; a bare string is a URL. */
export interface ProductImageRequest {
  url?: string;
  rank?: number;
}

/**
 * API `options` map on a variant: option title -> selected value. Titles are
 * merchant-defined, so only the value side can be typed; every entry is still
 * validated as a non-empty string.
 */
export interface VariantOptionsRequest {
  [optionTitle: string]: string;
}

/** API body of variant create/update and a nested product variant. */
export interface VariantRequest {
  title?: string;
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
  options?: VariantOptionsRequest | null;
}

export interface CreateProductInput {
  title: string;
  handle?: string;
  subtitle?: string;
  description?: string;
  isGiftcard: boolean;
  status: ProductStatus;
  thumbnail?: string;
  weight?: number;
  length?: number;
  height?: number;
  width?: number;
  originCountry?: string;
  hsCode?: string;
  midCode?: string;
  material?: string;
  discountable: boolean;
  externalId?: string;
  typeId?: string;
  collectionId?: string;
  metadata?: Metadata;
  options: ParsedOption[];
  variants: ParsedVariant[];
  images: ParsedImage[];
  tags: string[];
  categoryIds: string[];
  salesChannelIds: string[];
}

export interface UpdateProductInput {
  title?: string;
  handle?: string;
  subtitle?: string | null;
  description?: string | null;
  isGiftcard?: boolean;
  status?: ProductStatus;
  thumbnail?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  originCountry?: string | null;
  hsCode?: string | null;
  midCode?: string | null;
  material?: string | null;
  discountable?: boolean;
  externalId?: string | null;
  typeId?: string | null;
  collectionId?: string | null;
  metadata?: Metadata;
  images?: ParsedImage[];
  tags?: string[];
  categoryIds?: string[];
  salesChannelIds?: string[];
}

export async function resolveProductHandle(
  db: CommerceDatabase,
  storeId: string,
  title: string,
  requestedHandle?: string
): Promise<string> {
  const explicit = requestedHandle?.trim();
  let handle = explicit || slugify(title) || "product";

  const [existing] = await db
    .select({ id: product.id })
    .from(product)
    .where(
      and(
        eq(product.storeId, storeId),
        eq(product.handle, handle),
        isNull(product.deletedAt)
      )
    )
    .limit(1);

  if (existing) {
    if (explicit) {
      throw new CommerceError(
        "duplicate_error",
        `Product handle "${handle}" already exists`
      );
    }
    handle = `${handle}-${newId("p").slice(-6).toLowerCase()}`;
  }

  return handle;
}

export async function assertTypeAndCollection(
  db: CommerceDatabase,
  storeId: string,
  typeId?: string,
  collectionId?: string
): Promise<void> {
  if (typeId) {
    const [row] = await db
      .select({ id: productType.id })
      .from(productType)
      .where(
        and(
          eq(productType.id, typeId),
          eq(productType.storeId, storeId),
          isNull(productType.deletedAt)
        )
      )
      .limit(1);
    if (!row) {
      throw new CommerceError("invalid_data", "Unknown product type");
    }
  }

  if (collectionId) {
    const [row] = await db
      .select({ id: productCollection.id })
      .from(productCollection)
      .where(
        and(
          eq(productCollection.id, collectionId),
          eq(productCollection.storeId, storeId),
          isNull(productCollection.deletedAt)
        )
      )
      .limit(1);
    if (!row) {
      throw new CommerceError("invalid_data", "Unknown product collection");
    }
  }
}

export async function assertCategories(
  db: CommerceDatabase,
  storeId: string,
  categoryIds: string[]
): Promise<void> {
  const ids = unique(categoryIds);
  if (ids.length === 0) return;

  const rows = await inChunks(ids, (part) =>
    db
      .select({ id: productCategory.id })
      .from(productCategory)
      .where(
        and(
          eq(productCategory.storeId, storeId),
          inArray(productCategory.id, part),
          isNull(productCategory.deletedAt)
        )
      )
  );

  if (rows.length !== ids.length) {
    throw new CommerceError("invalid_data", "Unknown product category");
  }
}

export async function assertSalesChannels(
  db: CommerceDatabase,
  storeId: string,
  salesChannelIds: string[]
): Promise<void> {
  const ids = unique(salesChannelIds);
  if (ids.length === 0) return;

  const rows = await inChunks(ids, (part) =>
    db
      .select({ id: salesChannel.id })
      .from(salesChannel)
      .where(
        and(
          eq(salesChannel.storeId, storeId),
          inArray(salesChannel.id, part),
          isNull(salesChannel.deletedAt)
        )
      )
  );

  if (rows.length !== ids.length) {
    throw new CommerceError("invalid_data", "Unknown sales channel");
  }
}

export async function resolveTagRecords(
  db: CommerceDatabase,
  storeId: string,
  values: string[]
): Promise<{ id: string; value: string; created: boolean }[]> {
  const uniqueValues = unique(values);
  if (uniqueValues.length === 0) return [];

  const existing = await inChunks(uniqueValues, (part) =>
    db
      .select()
      .from(productTag)
      .where(
        and(
          eq(productTag.storeId, storeId),
          inArray(productTag.value, part),
          isNull(productTag.deletedAt)
        )
      )
  );

  const byValue = new Map(existing.map((row) => [row.value, row.id]));

  return uniqueValues.map((value) => {
    const id = byValue.get(value);
    if (id) {
      return { id, value, created: false };
    }
    return { id: newId(ID_PREFIX.productTag), value, created: true };
  });
}

export function parseCreateProductInput(
  input: CreateProductRequest
): CreateProductInput {
  assertRequestObject(input);

  const title = requiredString(input, "title", { maxLength: 200 });
  const handle = normalizeHandle(
    optionalString(input, "handle", { maxLength: 80 })
  );
  const status = optionalEnum(input, "status", PRODUCT_STATUSES) ?? "draft";
  const subtitle = optionalString(input, "subtitle", { maxLength: 200 });
  const description = optionalString(input, "description");
  const thumbnail = optionalString(input, "thumbnail", { maxLength: 500 });
  const weight = optionalNumber(input, "weight");
  const length = optionalNumber(input, "length");
  const height = optionalNumber(input, "height");
  const width = optionalNumber(input, "width");
  const originCountry = optionalString(input, "origin_country", {
    maxLength: 2,
  });
  const hsCode = optionalString(input, "hs_code", { maxLength: 32 });
  const midCode = optionalString(input, "mid_code", { maxLength: 32 });
  const material = optionalString(input, "material", { maxLength: 100 });
  const externalId = optionalString(input, "external_id", { maxLength: 100 });
  const typeId = optionalString(input, "type_id", { maxLength: 64 });
  const collectionId = optionalString(input, "collection_id", {
    maxLength: 64,
  });
  const metadata = optionalMetadata(input, "metadata");

  return {
    title,
    ...(handle !== undefined ? { handle } : {}),
    ...(subtitle !== undefined ? { subtitle } : {}),
    ...(description !== undefined ? { description } : {}),
    isGiftcard: optionalBoolean(input, "is_giftcard") ?? false,
    status,
    ...(thumbnail !== undefined ? { thumbnail } : {}),
    ...(weight !== undefined ? { weight } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(originCountry !== undefined ? { originCountry } : {}),
    ...(hsCode !== undefined ? { hsCode } : {}),
    ...(midCode !== undefined ? { midCode } : {}),
    ...(material !== undefined ? { material } : {}),
    discountable: optionalBoolean(input, "discountable") ?? true,
    ...(externalId !== undefined ? { externalId } : {}),
    ...(typeId !== undefined ? { typeId } : {}),
    ...(collectionId !== undefined ? { collectionId } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
    options: parseOptions(input.options),
    variants: parseVariants(input.variants),
    images: parseImages(input.images),
    tags: parseStringArray(input.tags, "tags"),
    categoryIds: parseStringArray(input.category_ids, "category_ids"),
    salesChannelIds: parseStringArray(
      input.sales_channel_ids,
      "sales_channel_ids"
    ),
  };
}

export function parseUpdateProductInput(
  input: UpdateProductRequest
): UpdateProductInput {
  assertRequestObject(input);

  const title = optionalString(input, "title", { maxLength: 200 });
  if (title !== undefined && title === "") {
    throw new CommerceError("invalid_data", "title must be a non-empty string");
  }

  const handle = normalizeHandle(
    optionalString(input, "handle", { maxLength: 80 })
  );

  const result: UpdateProductInput = {};

  if (title !== undefined) result.title = title;
  if (handle !== undefined) result.handle = handle;

  assignNullableString(result, "subtitle", input.subtitle, "subtitle", 200);
  assignNullableString(result, "description", input.description, "description");
  assignNullableString(result, "thumbnail", input.thumbnail, "thumbnail", 500);
  assignNullableString(
    result,
    "originCountry",
    input.origin_country,
    "origin_country",
    2
  );
  assignNullableString(result, "hsCode", input.hs_code, "hs_code", 32);
  assignNullableString(result, "midCode", input.mid_code, "mid_code", 32);
  assignNullableString(result, "material", input.material, "material", 100);
  assignNullableString(result, "externalId", input.external_id, "external_id", 100);
  assignNullableString(result, "typeId", input.type_id, "type_id", 64);
  assignNullableString(
    result,
    "collectionId",
    input.collection_id,
    "collection_id",
    64
  );

  if (input.is_giftcard !== undefined)
    result.isGiftcard = optionalBoolean(input, "is_giftcard");
  if (input.discountable !== undefined)
    result.discountable = optionalBoolean(input, "discountable");

  const status = optionalEnum(input, "status", PRODUCT_STATUSES);
  if (status !== undefined) result.status = status;

  if (input.weight !== undefined) result.weight = optionalNumber(input, "weight");
  if (input.length !== undefined) result.length = optionalNumber(input, "length");
  if (input.height !== undefined) result.height = optionalNumber(input, "height");
  if (input.width !== undefined) result.width = optionalNumber(input, "width");

  if (input.metadata !== undefined) {
    const metadata = optionalMetadata(input, "metadata");
    if (metadata !== undefined) result.metadata = metadata;
  }

  if (input.images !== undefined) result.images = parseImages(input.images);
  if (input.tags !== undefined)
    result.tags = parseStringArray(input.tags, "tags");
  if (input.category_ids !== undefined)
    result.categoryIds = parseStringArray(input.category_ids, "category_ids");
  if (input.sales_channel_ids !== undefined)
    result.salesChannelIds = parseStringArray(
      input.sales_channel_ids,
      "sales_channel_ids"
    );

  return result;
}

export interface VariantInput {
  title?: string;
  sku?: string | null;
  barcode?: string | null;
  ean?: string | null;
  upc?: string | null;
  allowBackorder?: boolean;
  manageInventory?: boolean;
  hsCode?: string | null;
  originCountry?: string | null;
  midCode?: string | null;
  material?: string | null;
  weight?: number | null;
  length?: number | null;
  height?: number | null;
  width?: number | null;
  variantRank?: number;
  thumbnail?: string | null;
  metadata?: Metadata;
  options?: Record<string, string>;
}

export function parseVariantInput(
  input: VariantRequest,
  requireTitle: true
): VariantInput & { title: string };

export function parseVariantInput(
  input: VariantRequest,
  requireTitle: false
): VariantInput;

export function parseVariantInput(
  input: VariantRequest,
  requireTitle: boolean
): VariantInput {
  assertRequestObject(input);
  const result: VariantInput = {};

  if (requireTitle) {
    result.title = requiredString(input, "title", { maxLength: 200 });
  } else {
    const title = optionalString(input, "title", { maxLength: 200 });
    if (title !== undefined) {
      if (title === "") {
        throw new CommerceError(
          "invalid_data",
          "title must be a non-empty string"
        );
      }
      result.title = title;
    }
  }

  assignNullableString(result, "sku", input.sku, "sku", 100);
  assignNullableString(result, "barcode", input.barcode, "barcode", 100);
  assignNullableString(result, "ean", input.ean, "ean", 100);
  assignNullableString(result, "upc", input.upc, "upc", 100);
  assignNullableString(result, "hsCode", input.hs_code, "hs_code", 32);
  assignNullableString(
    result,
    "originCountry",
    input.origin_country,
    "origin_country",
    2
  );
  assignNullableString(result, "midCode", input.mid_code, "mid_code", 32);
  assignNullableString(result, "material", input.material, "material", 100);
  assignNullableString(result, "thumbnail", input.thumbnail, "thumbnail", 500);

  if (input.allow_backorder !== undefined)
    result.allowBackorder = optionalBoolean(input, "allow_backorder");
  if (input.manage_inventory !== undefined)
    result.manageInventory = optionalBoolean(input, "manage_inventory");

  if (input.weight !== undefined)
    result.weight = optionalNumber(input, "weight") ?? null;
  if (input.length !== undefined)
    result.length = optionalNumber(input, "length") ?? null;
  if (input.height !== undefined)
    result.height = optionalNumber(input, "height") ?? null;
  if (input.width !== undefined)
    result.width = optionalNumber(input, "width") ?? null;

  if (input.variant_rank !== undefined) {
    result.variantRank = optionalNumber(input, "variant_rank");
  }

  if (input.metadata !== undefined) {
    const metadata = optionalMetadata(input, "metadata");
    if (metadata !== undefined) result.metadata = metadata;
  }

  if (input.options !== undefined) {
    result.options = parseOptionValues(input.options);
  }

  return result;
}

function parseOptionValues(
  value: VariantOptionsRequest | null | undefined
): Record<string, string> {
  if (value === undefined || value === null) {
    return {};
  }
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new CommerceError("invalid_data", "options must be an object");
  }

  const result: Record<string, string> = {};

  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw !== "string" || raw.trim() === "") {
      throw new CommerceError(
        "invalid_data",
        `options.${key} must be a non-empty string`
      );
    }
    result[key] = raw.trim();
  }

  return result;
}

function parseOptions(
  value: ProductOptionRequest[] | null | undefined
): ParsedOption[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new CommerceError("invalid_data", "options must be an array");
  }

  const seen = new Set<string>();

  return value.map((item, index) => {
    assertRequestObject(item, `options[${index}]`);
    const title = requiredString(item, "title", { maxLength: 100 });
    const normalized = title.toLowerCase();

    if (seen.has(normalized)) {
      throw new CommerceError(
        "invalid_data",
        `Duplicate product option "${title}"`
      );
    }
    seen.add(normalized);

    const values = Array.isArray(item.values)
      ? item.values.map((entry, valueIndex) => {
          if (typeof entry !== "string" || entry.trim() === "") {
            throw new CommerceError(
              "invalid_data",
              `options[${index}].values[${valueIndex}] must be a non-empty string`
            );
          }
          return entry.trim();
        })
      : [];

    return {
      title,
      isExclusive: optionalBoolean(item, "is_exclusive") ?? false,
      values: unique(values),
    };
  });
}

function parseVariants(
  value: VariantRequest[] | null | undefined
): ParsedVariant[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new CommerceError("invalid_data", "variants must be an array");
  }

  return value.map((item, index) => {
    const variant = parseVariantInput(item, true);

    return {
      title: variant.title,
      ...(variant.sku !== undefined ? { sku: variant.sku ?? undefined } : {}),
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
    };
  });
}

function parseImages(
  value: (string | ProductImageRequest)[] | null | undefined
): ParsedImage[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new CommerceError("invalid_data", "images must be an array");
  }

  return value.map((item, index) => {
    if (typeof item === "string") {
      const url = item.trim();
      if (!url) {
        throw new CommerceError(
          "invalid_data",
          `images[${index}] must be a non-empty URL`
        );
      }
      return { url, rank: index };
    }

    assertRequestObject(item, `images[${index}]`);
    return {
      url: requiredString(item, "url", { maxLength: 500 }),
      rank: optionalNumber(item, "rank") ?? index,
    };
  });
}

function parseStringArray(
  value: string[] | null | undefined,
  field: string
): string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be an array of strings`
    );
  }
  return unique(value.map((item) => item.trim()).filter(Boolean));
}

/**
 * Assigns an optional, nullable string field during an update. `undefined`
 * keeps the field untouched, `null` and `""` clear it, and any other value is
 * trimmed and length-checked exactly like `optionalString`.
 */
function assignNullableString<K extends string>(
  target: Partial<Record<K, string | null>>,
  key: K,
  value: string | null | undefined,
  field: string,
  maxLength?: number
): void {
  if (value === undefined) {
    return;
  }
  if (value === null || value === "") {
    target[key] = null;
    return;
  }
  if (typeof value !== "string") {
    throw new CommerceError("invalid_data", `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (maxLength && trimmed.length > maxLength) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be at most ${maxLength} characters`
    );
  }
  target[key] = trimmed;
}

function normalizeHandle(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const handle = slugify(value);
  if (!handle) {
    throw new CommerceError(
      "invalid_data",
      "handle must contain at least one letter or number"
    );
  }
  return handle;
}
