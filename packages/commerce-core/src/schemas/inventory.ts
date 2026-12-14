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
import { productVariant } from "./catalog";
import { store } from "./store";
import type { Metadata } from "@edgecart/contract";

/**
 * Inventory module (Medusa v2 field semantics).
 *
 * `inventory_level.reservedQuantity` is maintained by SQLite triggers on
 * `reservation_item` (see migration 0003); the API never writes it directly.
 * `available_quantity = stocked_quantity - reserved_quantity`.
 */

export const stockLocationAddress = sqliteTable(
  "stock_location_address",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    company: text("company"),
    address1: text("address_1"),
    address2: text("address_2"),
    city: text("city"),
    countryCode: text("country_code"),
    province: text("province"),
    postalCode: text("postal_code"),
    phone: text("phone"),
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
  },
  (table) => [
    index("ix_stock_location_address_store_id").on(table.storeId),
  ]
);

export const stockLocation = sqliteTable(
  "stock_location",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    addressId: text("address_id").references(() => stockLocationAddress.id, {
      onDelete: "set null",
    }),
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
    index("ix_stock_location_store_id").on(table.storeId),
    index("ix_stock_location_deleted_at").on(table.deletedAt),
  ]
);

export const inventoryItem = sqliteTable(
  "inventory_item",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    sku: text("sku"),
    originCountry: text("origin_country"),
    hsCode: text("hs_code"),
    midCode: text("mid_code"),
    material: text("material"),
    unitOfMeasure: text("unit_of_measure"),
    weight: real("weight"),
    length: real("length"),
    height: real("height"),
    width: real("width"),
    requiresShipping: integer("requires_shipping", { mode: "boolean" })
      .default(true)
      .notNull(),
    description: text("description"),
    title: text("title"),
    thumbnail: text("thumbnail"),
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
    uniqueIndex("uq_inventory_item_store_sku")
      .on(table.storeId, table.sku)
      .where(sql`deleted_at is null and sku is not null`),
    index("ix_inventory_item_store_id").on(table.storeId),
    index("ix_inventory_item_store_thumbnail").on(
      table.storeId,
      table.thumbnail
    ),
    index("ix_inventory_item_deleted_at").on(table.deletedAt),
  ]
);

export const inventoryLevel = sqliteTable(
  "inventory_level",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    inventoryItemId: text("inventory_item_id")
      .notNull()
      .references(() => inventoryItem.id, { onDelete: "cascade" }),
    locationId: text("location_id")
      .notNull()
      .references(() => stockLocation.id, { onDelete: "cascade" }),
    stockedQuantity: integer("stocked_quantity").default(0).notNull(),
    reservedQuantity: integer("reserved_quantity").default(0).notNull(),
    incomingQuantity: integer("incoming_quantity").default(0).notNull(),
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
    uniqueIndex("uq_inventory_level_item_location")
      .on(table.inventoryItemId, table.locationId)
      .where(sql`deleted_at is null`),
    index("ix_inventory_level_store_id").on(table.storeId),
    index("ix_inventory_level_location_id").on(table.locationId),
  ]
);

export const reservationItem = sqliteTable(
  "reservation_item",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    inventoryItemId: text("inventory_item_id")
      .notNull()
      .references(() => inventoryItem.id, { onDelete: "cascade" }),
    lineItemId: text("line_item_id"),
    locationId: text("location_id")
      .notNull()
      .references(() => stockLocation.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    allowBackorder: integer("allow_backorder", { mode: "boolean" })
      .default(false)
      .notNull(),
    rawQuantity: text("raw_quantity", { mode: "json" }).$type<
      Metadata
    >(),
    externalId: text("external_id"),
    description: text("description"),
    createdBy: text("created_by"),
    /**
     * Set when this row is the remainder of a partially consumed
     * reservation. The unique index below makes concurrent fulfillments of
     * the same line conflict instead of both splitting the same reservation
     * (which would overstate `reserved_quantity`).
     */
    splitFrom: text("split_from"),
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
    index("ix_reservation_item_store_id").on(table.storeId),
    index("ix_reservation_item_item_location").on(
      table.inventoryItemId,
      table.locationId
    ),
    index("ix_reservation_item_line_item_id").on(table.lineItemId),
    index("ix_reservation_item_deleted_at").on(table.deletedAt),
    uniqueIndex("uq_reservation_item_split")
      .on(table.splitFrom)
      .where(sql`split_from is not null`),
  ]
);

export const productVariantInventoryItem = sqliteTable(
  "product_variant_inventory_item",
  {
    variantId: text("variant_id")
      .notNull()
      .references(() => productVariant.id, { onDelete: "cascade" }),
    inventoryItemId: text("inventory_item_id")
      .notNull()
      .references(() => inventoryItem.id, { onDelete: "cascade" }),
    requiredQuantity: integer("required_quantity").default(1).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.variantId, table.inventoryItemId] }),
    index("ix_product_variant_inventory_item_item_id").on(
      table.inventoryItemId
    ),
  ]
);
