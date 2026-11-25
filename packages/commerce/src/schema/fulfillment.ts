import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { currency } from "./currency";
import { stockLocation } from "./inventory";
import { order, orderLineItem } from "./order";
import { region } from "./region";
import { store } from "./store";

/**
 * Fulfillment module (Medusa v2 field semantics).
 *
 * Shipping options own a small price table instead of a full price set; the
 * store API resolves a single currency/region amount per option.
 */

export const FULFILLMENT_STATUSES = [
  "not_fulfilled",
  "partially_fulfilled",
  "fulfilled",
  "partially_shipped",
  "shipped",
  "partially_delivered",
  "delivered",
  "canceled",
] as const;
export type FulfillmentStatus = (typeof FULFILLMENT_STATUSES)[number];

export const fulfillmentSet = sqliteTable(
  "fulfillment_set",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").notNull(),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    uniqueIndex("uq_fulfillment_set_store_name")
      .on(table.storeId, table.name)
      .where(sql`deleted_at is null`),
    index("ix_fulfillment_set_store_id").on(table.storeId),
  ]
);

export const serviceZone = sqliteTable(
  "service_zone",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    fulfillmentSetId: text("fulfillment_set_id")
      .notNull()
      .references(() => fulfillmentSet.id, { onDelete: "cascade" }),
    /** Geo zones: [{ type: "country", country_code: "us" }] */
    geoZones: text("geo_zones", { mode: "json" })
      .$type<Record<string, unknown>[]>()
      .default([])
      .notNull(),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    uniqueIndex("uq_service_zone_store_name")
      .on(table.storeId, table.name)
      .where(sql`deleted_at is null`),
    index("ix_service_zone_store_id").on(table.storeId),
    index("ix_service_zone_fulfillment_set_id").on(table.fulfillmentSetId),
  ]
);

export const shippingProfile = sqliteTable(
  "shipping_profile",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").default("default").notNull(),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    uniqueIndex("uq_shipping_profile_store_name")
      .on(table.storeId, table.name)
      .where(sql`deleted_at is null`),
    index("ix_shipping_profile_store_id").on(table.storeId),
  ]
);

export const shippingOptionType = sqliteTable(
  "shipping_option_type",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    description: text("description"),
    code: text("code").notNull(),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    uniqueIndex("uq_shipping_option_type_store_code")
      .on(table.storeId, table.code)
      .where(sql`deleted_at is null`),
    index("ix_shipping_option_type_store_id").on(table.storeId),
  ]
);

export const shippingOption = sqliteTable(
  "shipping_option",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    priceType: text("price_type").default("flat").notNull(),
    data: text("data", { mode: "json" }).$type<Record<string, unknown>>(),
    serviceZoneId: text("service_zone_id").references(() => serviceZone.id, {
      onDelete: "set null",
    }),
    shippingProfileId: text("shipping_profile_id").references(
      () => shippingProfile.id,
      { onDelete: "set null" }
    ),
    providerId: text("provider_id"),
    shippingOptionTypeId: text("shipping_option_type_id").references(
      () => shippingOptionType.id,
      { onDelete: "set null" }
    ),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    uniqueIndex("uq_shipping_option_store_name")
      .on(table.storeId, table.name)
      .where(sql`deleted_at is null`),
    index("ix_shipping_option_store_id").on(table.storeId),
    index("ix_shipping_option_service_zone_id").on(table.serviceZoneId),
  ]
);

export const shippingOptionPrice = sqliteTable(
  "shipping_option_price",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    shippingOptionId: text("shipping_option_id")
      .notNull()
      .references(() => shippingOption.id, { onDelete: "cascade" }),
    currencyCode: text("currency_code")
      .notNull()
      .references(() => currency.code),
    regionId: text("region_id").references(() => region.id, {
      onDelete: "cascade",
    }),
    /** Integer minor units. */
    amount: integer("amount").notNull(),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    uniqueIndex("uq_shipping_option_price_currency")
      .on(table.shippingOptionId, table.currencyCode)
      .where(sql`region_id is null`),
    uniqueIndex("uq_shipping_option_price_region")
      .on(table.shippingOptionId, table.regionId)
      .where(sql`region_id is not null`),
    index("ix_shipping_option_price_option_id").on(table.shippingOptionId),
  ]
);

export const fulfillmentAddress = sqliteTable(
  "fulfillment_address",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    company: text("company"),
    firstName: text("first_name"),
    lastName: text("last_name"),
    address1: text("address_1"),
    address2: text("address_2"),
    city: text("city"),
    countryCode: text("country_code"),
    province: text("province"),
    postalCode: text("postal_code"),
    phone: text("phone"),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    index("ix_fulfillment_address_store_id").on(table.storeId),
  ]
);

export const fulfillment = sqliteTable(
  "fulfillment",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    locationId: text("location_id").references(() => stockLocation.id, {
      onDelete: "set null",
    }),
    providerId: text("provider_id"),
    shippingOptionId: text("shipping_option_id").references(
      () => shippingOption.id,
      { onDelete: "set null" }
    ),
    requiresShipping: integer("requires_shipping", { mode: "boolean" })
      .default(true)
      .notNull(),
    data: text("data", { mode: "json" }).$type<Record<string, unknown>>(),
    deliveryAddressId: text("delivery_address_id").references(
      () => fulfillmentAddress.id,
      { onDelete: "set null" }
    ),
    packedAt: integer("packed_at", { mode: "timestamp_ms" }),
    shippedAt: integer("shipped_at", { mode: "timestamp_ms" }),
    deliveredAt: integer("delivered_at", { mode: "timestamp_ms" }),
    canceledAt: integer("canceled_at", { mode: "timestamp_ms" }),
    markedShippedBy: text("marked_shipped_by"),
    createdBy: text("created_by"),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    index("ix_fulfillment_store_id").on(table.storeId),
    index("ix_fulfillment_order_id").on(table.orderId),
    index("ix_fulfillment_deleted_at").on(table.deletedAt),
  ]
);

export const fulfillmentItem = sqliteTable(
  "fulfillment_item",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    fulfillmentId: text("fulfillment_id")
      .notNull()
      .references(() => fulfillment.id, { onDelete: "cascade" }),
    itemId: text("item_id")
      .notNull()
      .references(() => orderLineItem.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    uniqueIndex("uq_fulfillment_item_fulfillment_item").on(
      table.fulfillmentId,
      table.itemId
    ),
    index("ix_fulfillment_item_fulfillment_id").on(table.fulfillmentId),
  ]
);

export const fulfillmentLabel = sqliteTable(
  "fulfillment_label",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    fulfillmentId: text("fulfillment_id")
      .notNull()
      .references(() => fulfillment.id, { onDelete: "cascade" }),
    trackingNumber: text("tracking_number").notNull(),
    trackingUrl: text("tracking_url"),
    labelUrl: text("label_url"),
    metadata: text("metadata", { mode: "json" }).$type<
      Record<string, unknown>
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
    index("ix_fulfillment_label_fulfillment_id").on(table.fulfillmentId),
  ]
);
