import { sql } from "drizzle-orm";
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";
import { product, productVariant } from "./catalog";
import type {
  CartAdjustmentData,
  ShippingMethodData,
  TaxLineData,
  VariantOptionValue,
} from "../common/data";
import { currency } from "./currency";
import { customer } from "./customer";
import { region } from "./region";
import { salesChannel } from "./sales-channel";
import { store } from "./store";
import type { Metadata } from "../common/metadata";

/**
 * Cart is open while `completed_at` is null. Totals are computed on read,
 * never stored (Medusa semantics), so discounts/tax can be added later
 * without migrating columns.
 */

export const cart = sqliteTable(
  "cart",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    regionId: text("region_id").references(() => region.id, {
      onDelete: "set null",
    }),
    customerId: text("customer_id").references(() => customer.id, {
      onDelete: "set null",
    }),
    salesChannelId: text("sales_channel_id").references(() => salesChannel.id, {
      onDelete: "set null",
    }),
    email: text("email"),
    currencyCode: text("currency_code")
      .notNull()
      .references(() => currency.code),
    locale: text("locale"),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    shippingAddressId: text("shipping_address_id"),
    billingAddressId: text("billing_address_id"),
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
    index("ix_cart_store_id").on(table.storeId),
    index("ix_cart_customer_id").on(table.customerId),
    index("ix_cart_completed_at").on(table.completedAt),
    index("ix_cart_deleted_at").on(table.deletedAt),
  ]
);

export const cartLineItem = sqliteTable(
  "cart_line_item",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    cartId: text("cart_id")
      .notNull()
      .references(() => cart.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    subtitle: text("subtitle"),
    thumbnail: text("thumbnail"),
    quantity: integer("quantity").notNull(),
    variantId: text("variant_id").references(() => productVariant.id, {
      onDelete: "set null",
    }),
    productId: text("product_id").references(() => product.id, {
      onDelete: "set null",
    }),
    productTitle: text("product_title"),
    productDescription: text("product_description"),
    productSubtitle: text("product_subtitle"),
    productType: text("product_type"),
    productTypeId: text("product_type_id"),
    productCollection: text("product_collection"),
    productHandle: text("product_handle"),
    variantSku: text("variant_sku"),
    variantBarcode: text("variant_barcode"),
    variantTitle: text("variant_title"),
    variantOptionValues: text("variant_option_values", { mode: "json" }).$type<
      VariantOptionValue[]
    >(),
    requiresShipping: integer("requires_shipping", { mode: "boolean" })
      .default(true)
      .notNull(),
    isDiscountable: integer("is_discountable", { mode: "boolean" })
      .default(true)
      .notNull(),
    isGiftcard: integer("is_giftcard", { mode: "boolean" })
      .default(false)
      .notNull(),
    isTaxInclusive: integer("is_tax_inclusive", { mode: "boolean" })
      .default(false)
      .notNull(),
    isCustomPrice: integer("is_custom_price", { mode: "boolean" })
      .default(false)
      .notNull(),
    compareAtUnitPrice: integer("compare_at_unit_price"),
    unitPrice: integer("unit_price").notNull(),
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
    index("ix_cart_line_item_cart_id").on(table.cartId),
    index("ix_cart_line_item_store_id").on(table.storeId),
    index("ix_cart_line_item_variant_id").on(table.variantId),
  ]
);

export const cartAddress = sqliteTable(
  "cart_address",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    customerId: text("customer_id").references(() => customer.id, {
      onDelete: "set null",
    }),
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
    index("ix_cart_address_store_id").on(table.storeId),
    index("ix_cart_address_customer_id").on(table.customerId),
  ]
);

export const cartShippingMethod = sqliteTable(
  "cart_shipping_method",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    cartId: text("cart_id")
      .notNull()
      .references(() => cart.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    amount: integer("amount").notNull(),
    isTaxInclusive: integer("is_tax_inclusive", { mode: "boolean" })
      .default(false)
      .notNull(),
    shippingOptionId: text("shipping_option_id"),
    data: text("data", { mode: "json" }).$type<ShippingMethodData>(),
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
    index("ix_cart_shipping_method_cart_id").on(table.cartId),
    index("ix_cart_shipping_method_store_id").on(table.storeId),
  ]
);

export const cartLineItemAdjustment = sqliteTable(
  "cart_line_item_adjustment",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    cartId: text("cart_id")
      .notNull()
      .references(() => cart.id, { onDelete: "cascade" }),
    itemId: text("item_id")
      .notNull()
      .references(() => cartLineItem.id, { onDelete: "cascade" }),
    code: text("code"),
    promotionId: text("promotion_id"),
    amount: integer("amount").notNull(),
    isTaxInclusive: integer("is_tax_inclusive", { mode: "boolean" })
      .default(false)
      .notNull(),
    description: text("description"),
    providerId: text("provider_id"),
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
    index("ix_cart_line_item_adjustment_item_id").on(table.itemId),
  ]
);

export const cartLineItemTaxLine = sqliteTable(
  "cart_line_item_tax_line",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    cartId: text("cart_id")
      .notNull()
      .references(() => cart.id, { onDelete: "cascade" }),
    itemId: text("item_id")
      .notNull()
      .references(() => cartLineItem.id, { onDelete: "cascade" }),
    description: text("description"),
    code: text("code"),
    rate: real("rate").default(0).notNull(),
    providerId: text("provider_id"),
    taxRateId: text("tax_rate_id"),
    data: text("data", { mode: "json" }).$type<TaxLineData>(),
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
  (table) => [index("ix_cart_line_item_tax_line_item_id").on(table.itemId)]
);

export const cartShippingMethodAdjustment = sqliteTable(
  "cart_shipping_method_adjustment",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    cartId: text("cart_id")
      .notNull()
      .references(() => cart.id, { onDelete: "cascade" }),
    shippingMethodId: text("shipping_method_id")
      .notNull()
      .references(() => cartShippingMethod.id, { onDelete: "cascade" }),
    code: text("code"),
    promotionId: text("promotion_id"),
    amount: integer("amount").notNull(),
    isTaxInclusive: integer("is_tax_inclusive", { mode: "boolean" })
      .default(false)
      .notNull(),
    description: text("description"),
    providerId: text("provider_id"),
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
    index("ix_cart_shipping_method_adjustment_method_id").on(
      table.shippingMethodId
    ),
  ]
);

export const cartShippingMethodTaxLine = sqliteTable(
  "cart_shipping_method_tax_line",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    cartId: text("cart_id")
      .notNull()
      .references(() => cart.id, { onDelete: "cascade" }),
    shippingMethodId: text("shipping_method_id")
      .notNull()
      .references(() => cartShippingMethod.id, { onDelete: "cascade" }),
    description: text("description"),
    code: text("code"),
    rate: real("rate").default(0).notNull(),
    providerId: text("provider_id"),
    taxRateId: text("tax_rate_id"),
    data: text("data", { mode: "json" }).$type<TaxLineData>(),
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
    index("ix_cart_shipping_method_tax_line_method_id").on(
      table.shippingMethodId
    ),
  ]
);
