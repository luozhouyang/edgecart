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
  expectObject,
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

export function parseCreateProductInput(input: unknown): CreateProductInput {
  const body = expectObject(input);

  const title = requiredString(body, "title", { maxLength: 200 });
  const handle = normalizeHandle(optionalString(body, "handle", { maxLength: 80 }));
  const status = optionalEnum(body, "status", PRODUCT_STATUSES) ?? "draft";

  return {
    title,
    ...(handle !== undefined ? { handle } : {}),
    ...(optionalString(body, "subtitle", { maxLength: 200 }) !== undefined
      ? { subtitle: optionalString(body, "subtitle", { maxLength: 200 }) }
      : {}),
    ...(optionalString(body, "description") !== undefined
      ? { description: optionalString(body, "description") }
      : {}),
    isGiftcard: optionalBoolean(body, "is_giftcard") ?? false,
    status,
    ...(optionalString(body, "thumbnail", { maxLength: 500 }) !== undefined
      ? { thumbnail: optionalString(body, "thumbnail", { maxLength: 500 }) }
      : {}),
    ...(optionalNumber(body, "weight") !== undefined
      ? { weight: optionalNumber(body, "weight") }
      : {}),
    ...(optionalNumber(body, "length") !== undefined
      ? { length: optionalNumber(body, "length") }
      : {}),
    ...(optionalNumber(body, "height") !== undefined
      ? { height: optionalNumber(body, "height") }
      : {}),
    ...(optionalNumber(body, "width") !== undefined
      ? { width: optionalNumber(body, "width") }
      : {}),
    ...(optionalString(body, "origin_country", { maxLength: 2 }) !== undefined
      ? { originCountry: optionalString(body, "origin_country", { maxLength: 2 }) }
      : {}),
    ...(optionalString(body, "hs_code", { maxLength: 32 }) !== undefined
      ? { hsCode: optionalString(body, "hs_code", { maxLength: 32 }) }
      : {}),
    ...(optionalString(body, "mid_code", { maxLength: 32 }) !== undefined
      ? { midCode: optionalString(body, "mid_code", { maxLength: 32 }) }
      : {}),
    ...(optionalString(body, "material", { maxLength: 100 }) !== undefined
      ? { material: optionalString(body, "material", { maxLength: 100 }) }
      : {}),
    discountable: optionalBoolean(body, "discountable") ?? true,
    ...(optionalString(body, "external_id", { maxLength: 100 }) !== undefined
      ? { externalId: optionalString(body, "external_id", { maxLength: 100 }) }
      : {}),
    ...(optionalString(body, "type_id", { maxLength: 64 }) !== undefined
      ? { typeId: optionalString(body, "type_id", { maxLength: 64 }) }
      : {}),
    ...(optionalString(body, "collection_id", { maxLength: 64 }) !== undefined
      ? {
          collectionId: optionalString(body, "collection_id", { maxLength: 64 }),
        }
      : {}),
    ...(() => {
      const metadata = optionalMetadata(body);
      return metadata !== undefined ? { metadata } : {};
    })(),
    options: parseOptions(body.options),
    variants: parseVariants(body.variants),
    images: parseImages(body.images),
    tags: parseStringArray(body.tags, "tags"),
    categoryIds: parseStringArray(body.category_ids, "category_ids"),
    salesChannelIds: parseStringArray(
      body.sales_channel_ids,
      "sales_channel_ids"
    ),
  };
}

export function parseUpdateProductInput(input: unknown): UpdateProductInput {
  const body = expectObject(input);

  const title = optionalString(body, "title", { maxLength: 200 });
  if (title !== undefined && title === "") {
    throw new CommerceError("invalid_data", "title must be a non-empty string");
  }

  const handle = normalizeHandle(
    optionalString(body, "handle", { maxLength: 80 })
  );

  const result: UpdateProductInput = {};

  if (title !== undefined) result.title = title;
  if (handle !== undefined) result.handle = handle;

  assignNullableString(result, "subtitle", body, "subtitle", 200);
  assignNullableString(result, "description", body, "description");
  assignNullableString(result, "thumbnail", body, "thumbnail", 500);
  assignNullableString(result, "originCountry", body, "origin_country", 2);
  assignNullableString(result, "hsCode", body, "hs_code", 32);
  assignNullableString(result, "midCode", body, "mid_code", 32);
  assignNullableString(result, "material", body, "material", 100);
  assignNullableString(result, "externalId", body, "external_id", 100);
  assignNullableString(result, "typeId", body, "type_id", 64);
  assignNullableString(result, "collectionId", body, "collection_id", 64);

  if (body.is_giftcard !== undefined)
    result.isGiftcard = optionalBoolean(body, "is_giftcard");
  if (body.discountable !== undefined)
    result.discountable = optionalBoolean(body, "discountable");

  const status = optionalEnum(body, "status", PRODUCT_STATUSES);
  if (status !== undefined) result.status = status;

  for (const [field, key] of [
    ["weight", "weight"],
    ["length", "length"],
    ["height", "height"],
    ["width", "width"],
  ] as const) {
    if (body[field] !== undefined) {
      const value = optionalNumber(body, field);
      result[key] = value === null ? null : value;
    }
  }

  if (body.metadata !== undefined) {
    const metadata = optionalMetadata(body);
    if (metadata !== undefined) result.metadata = metadata;
  }

  if (body.images !== undefined) result.images = parseImages(body.images);
  if (body.tags !== undefined)
    result.tags = parseStringArray(body.tags, "tags");
  if (body.category_ids !== undefined)
    result.categoryIds = parseStringArray(body.category_ids, "category_ids");
  if (body.sales_channel_ids !== undefined)
    result.salesChannelIds = parseStringArray(
      body.sales_channel_ids,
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
  input: unknown,
  requireTitle: true
): VariantInput & { title: string };

export function parseVariantInput(
  input: unknown,
  requireTitle: false
): VariantInput;

export function parseVariantInput(
  input: unknown,
  requireTitle: boolean
): VariantInput {
  const body = expectObject(input);
  const result: VariantInput = {};

  if (requireTitle) {
    result.title = requiredString(body, "title", { maxLength: 200 });
  } else {
    const title = optionalString(body, "title", { maxLength: 200 });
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

  assignNullableString(result, "sku", body, "sku", 100);
  assignNullableString(result, "barcode", body, "barcode", 100);
  assignNullableString(result, "ean", body, "ean", 100);
  assignNullableString(result, "upc", body, "upc", 100);
  assignNullableString(result, "hsCode", body, "hs_code", 32);
  assignNullableString(result, "originCountry", body, "origin_country", 2);
  assignNullableString(result, "midCode", body, "mid_code", 32);
  assignNullableString(result, "material", body, "material", 100);
  assignNullableString(result, "thumbnail", body, "thumbnail", 500);

  if (body.allow_backorder !== undefined)
    result.allowBackorder = optionalBoolean(body, "allow_backorder");
  if (body.manage_inventory !== undefined)
    result.manageInventory = optionalBoolean(body, "manage_inventory");

  for (const [field, key] of [
    ["weight", "weight"],
    ["length", "length"],
    ["height", "height"],
    ["width", "width"],
  ] as const) {
    if (body[field] !== undefined) {
      result[key] = optionalNumber(body, field) ?? null;
    }
  }

  if (body.variant_rank !== undefined) {
    result.variantRank = optionalNumber(body, "variant_rank");
  }

  if (body.metadata !== undefined) {
    const metadata = optionalMetadata(body);
    if (metadata !== undefined) result.metadata = metadata;
  }

  if (body.options !== undefined) {
    result.options = parseOptionValues(body.options);
  }

  return result;
}

function parseOptionValues(value: unknown): Record<string, string> {
  const object = expectObject(value, "options");
  const result: Record<string, string> = {};

  for (const [key, raw] of Object.entries(object)) {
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

function parseOptions(value: unknown): ParsedOption[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new CommerceError("invalid_data", "options must be an array");
  }

  const seen = new Set<string>();

  return value.map((item, index) => {
    const option = expectObject(item, `options[${index}]`);
    const title = requiredString(option, "title", { maxLength: 100 });
    const normalized = title.toLowerCase();

    if (seen.has(normalized)) {
      throw new CommerceError(
        "invalid_data",
        `Duplicate product option "${title}"`
      );
    }
    seen.add(normalized);

    const values = Array.isArray(option.values)
      ? option.values.map((entry, valueIndex) => {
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
      isExclusive: optionalBoolean(option, "is_exclusive") ?? false,
      values: unique(values),
    };
  });
}

function parseVariants(value: unknown): ParsedVariant[] {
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

function parseImages(value: unknown): ParsedImage[] {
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

    const image = expectObject(item, `images[${index}]`);
    return {
      url: requiredString(image, "url", { maxLength: 500 }),
      rank: optionalNumber(image, "rank") ?? index,
    };
  });
}

function parseStringArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new CommerceError(
      "invalid_data",
      `${field} must be an array of strings`
    );
  }
  return unique(
    value.map((item) => (item as string).trim()).filter(Boolean)
  );
}

function assignNullableString(
  target: object,
  key: string,
  body: Record<string, unknown>,
  field: string,
  maxLength?: number
): void {
  if (body[field] === undefined) {
    return;
  }
  const value = body[field];
  const store = target as Record<string, unknown>;
  if (value === null || value === "") {
    store[key] = null;
    return;
  }
  store[key] = optionalString(body, field, { maxLength }) ?? null;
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
