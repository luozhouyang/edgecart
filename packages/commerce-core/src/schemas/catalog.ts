import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { ProductStatus, Metadata } from "@edgecart/contract";
import { PRODUCT_STATUSES } from "@edgecart/contract";
import { salesChannel } from "./sales-channel";
import { store } from "./store";

/**
 * Catalog schema (Medusa v2 field semantics, D1 physical types).
 *
 * - IDs: `prefix_<ULID>`; tenant tables always carry `store_id`.
 * - Money is not stored here: prices live in the pricing module.
 * - Soft delete: `deleted_at` is epoch ms; unique indexes are partial.
 */




export const productType = sqliteTable(
  "product_type",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    value: text("value").notNull(),
    externalId: text("external_id"),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_product_type_store_value")
      .on(table.storeId, table.value)
      .where(sql`deleted_at is null`),
    index("ix_product_type_store_id").on(table.storeId),
  ]
);

export const productCollection = sqliteTable(
  "product_collection",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    handle: text("handle").notNull(),
    externalId: text("external_id"),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_product_collection_store_handle")
      .on(table.storeId, table.handle)
      .where(sql`deleted_at is null`),
    index("ix_product_collection_store_id").on(table.storeId),
  ]
);

export const productCategory = sqliteTable(
  "product_category",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    handle: text("handle").notNull(),
    /** Materialized path, e.g. `pcat_a.pcat_b`. */
    mpath: text("mpath"),
    isActive: integer("is_active", { mode: "boolean" })
      .default(true)
      .notNull(),
    isInternal: integer("is_internal", { mode: "boolean" })
      .default(false)
      .notNull(),
    rank: integer("rank").default(0).notNull(),
    externalId: text("external_id"),
    parentCategoryId: text("parent_category_id"),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_product_category_store_handle")
      .on(table.storeId, table.handle)
      .where(sql`deleted_at is null`),
    index("ix_product_category_store_id").on(table.storeId),
    index("ix_product_category_parent").on(table.parentCategoryId),
  ]
);

export const productTag = sqliteTable(
  "product_tag",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    value: text("value").notNull(),
    externalId: text("external_id"),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_product_tag_store_value")
      .on(table.storeId, table.value)
      .where(sql`deleted_at is null`),
    index("ix_product_tag_store_id").on(table.storeId),
  ]
);

export const product = sqliteTable(
  "product",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    handle: text("handle").notNull(),
    subtitle: text("subtitle"),
    description: text("description"),
    isGiftcard: integer("is_giftcard", { mode: "boolean" })
      .default(false)
      .notNull(),
    status: text("status").$type<ProductStatus>().default("draft").notNull(),
    thumbnail: text("thumbnail"),
    weight: real("weight"),
    length: real("length"),
    height: real("height"),
    width: real("width"),
    originCountry: text("origin_country"),
    hsCode: text("hs_code"),
    midCode: text("mid_code"),
    material: text("material"),
    discountable: integer("discountable", { mode: "boolean" })
      .default(true)
      .notNull(),
    externalId: text("external_id"),
    typeId: text("type_id").references(() => productType.id),
    collectionId: text("collection_id").references(() => productCollection.id),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_product_store_handle")
      .on(table.storeId, table.handle)
      .where(sql`deleted_at is null`),
    index("ix_product_store_id").on(table.storeId),
    index("ix_product_store_thumbnail").on(table.storeId, table.thumbnail),
    index("ix_product_status").on(table.status),
    index("ix_product_collection_id").on(table.collectionId),
    index("ix_product_type_id").on(table.typeId),
    index("ix_product_deleted_at").on(table.deletedAt),
  ]
);

export const productOption = sqliteTable(
  "product_option",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    /**
     * null = store-wide option reusable across products (Medusa's global
     * option mode). Non-null = product-scoped option.
     */
    productId: text("product_id").references(() => product.id, {
      onDelete: "cascade",
    }),
    title: text("title").notNull(),
    isExclusive: integer("is_exclusive", { mode: "boolean" })
      .default(false)
      .notNull(),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("ix_product_option_store_id").on(table.storeId),
    index("ix_product_option_product_id").on(table.productId),
  ]
);

export const productOptionValue = sqliteTable(
  "product_option_value",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    optionId: text("option_id")
      .notNull()
      .references(() => productOption.id, { onDelete: "cascade" }),
    value: text("value").notNull(),
    rank: integer("rank").default(0).notNull(),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_product_option_value_option_value")
      .on(table.optionId, table.value)
      .where(sql`deleted_at is null`),
    index("ix_product_option_value_option_id").on(table.optionId),
    index("ix_product_option_value_store_id").on(table.storeId),
  ]
);

export const productVariant = sqliteTable(
  "product_variant",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    sku: text("sku"),
    barcode: text("barcode"),
    ean: text("ean"),
    upc: text("upc"),
    allowBackorder: integer("allow_backorder", { mode: "boolean" })
      .default(false)
      .notNull(),
    manageInventory: integer("manage_inventory", { mode: "boolean" })
      .default(true)
      .notNull(),
    hsCode: text("hs_code"),
    originCountry: text("origin_country"),
    midCode: text("mid_code"),
    material: text("material"),
    weight: real("weight"),
    length: real("length"),
    height: real("height"),
    width: real("width"),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    variantRank: integer("variant_rank").default(0).notNull(),
    thumbnail: text("thumbnail"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("uq_product_variant_store_sku")
      .on(table.storeId, table.sku)
      .where(sql`deleted_at is null and sku is not null`),
    uniqueIndex("uq_product_variant_store_barcode")
      .on(table.storeId, table.barcode)
      .where(sql`deleted_at is null and barcode is not null`),
    uniqueIndex("uq_product_variant_store_ean")
      .on(table.storeId, table.ean)
      .where(sql`deleted_at is null and ean is not null`),
    uniqueIndex("uq_product_variant_store_upc")
      .on(table.storeId, table.upc)
      .where(sql`deleted_at is null and upc is not null`),
    index("ix_product_variant_store_id").on(table.storeId),
    index("ix_product_variant_store_thumbnail").on(
      table.storeId,
      table.thumbnail
    ),
    index("ix_product_variant_product_id").on(table.productId),
  ]
);

export const productImage = sqliteTable(
  "product_image",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    rank: integer("rank").default(0).notNull(),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
    deletedAt: integer("deleted_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    index("ix_product_image_store_id").on(table.storeId),
    index("ix_product_image_store_url").on(table.storeId, table.url),
    index("ix_product_image_product_id").on(table.productId),
  ]
);

export const productSalesChannel = sqliteTable(
  "product_sales_channel",
  {
    productId: text("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    salesChannelId: text("sales_channel_id")
      .notNull()
      .references(() => salesChannel.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.productId, table.salesChannelId] }),
    index("ix_product_sales_channel_sales_channel_id").on(
      table.salesChannelId
    ),
  ]
);

export const productVariantOption = sqliteTable(
  "product_variant_option",
  {
    variantId: text("variant_id")
      .notNull()
      .references(() => productVariant.id, { onDelete: "cascade" }),
    optionValueId: text("option_value_id")
      .notNull()
      .references(() => productOptionValue.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.variantId, table.optionValueId] }),
    index("ix_product_variant_option_option_value_id").on(
      table.optionValueId
    ),
  ]
);

export const productCategoryProduct = sqliteTable(
  "product_category_product",
  {
    productId: text("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    categoryId: text("category_id")
      .notNull()
      .references(() => productCategory.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.productId, table.categoryId] }),
    index("ix_product_category_product_category_id").on(table.categoryId),
  ]
);

export const productTags = sqliteTable(
  "product_tags",
  {
    productId: text("product_id")
      .notNull()
      .references(() => product.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => productTag.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.productId, table.tagId] }),
    index("ix_product_tags_tag_id").on(table.tagId),
  ]
);
