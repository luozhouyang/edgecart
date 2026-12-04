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
import type { OrderStatus, ShippingMethodData, TaxLineData, VariantOptionValue, Metadata, TotalsSnapshot } from "@edgecart/contract";
import { currency } from "./currency";
import { customer } from "./customer";
import { region } from "./region";
import { salesChannel } from "./sales-channel";
import { store } from "./store";


export const ORDER_STATUSES = [
  "pending",
  "completed",
  "draft",
  "archived",
  "canceled",
  "requires_action",
] as const satisfies readonly OrderStatus[];

type AssertNever<T extends never> = T;
type _OrderStatusesCovered = AssertNever<
  Exclude<OrderStatus, (typeof ORDER_STATUSES)[number]>
>;

export const ORDER_PAYMENT_STATUSES = [
  "not_paid",
  "awaiting",
  "authorized",
  "partially_authorized",
  "captured",
  "partially_captured",
  "partially_refunded",
  "refunded",
  "canceled",
  "requires_action",
] as const;
export type OrderPaymentStatus = (typeof ORDER_PAYMENT_STATUSES)[number];

export const ORDER_FULFILLMENT_STATUSES = [
  "not_fulfilled",
  "partially_fulfilled",
  "fulfilled",
  "partially_shipped",
  "shipped",
  "partially_delivered",
  "delivered",
  "canceled",
] as const;
export type OrderFulfillmentStatus =
  (typeof ORDER_FULFILLMENT_STATUSES)[number];

export const storeSequence = sqliteTable(
  "store_sequence",
  {
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    value: integer("value").default(0).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.storeId, table.name] })]
);

export const order = sqliteTable(
  "order",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    /** Enforces one order per cart even under concurrent checkout. */
    cartId: text("cart_id").notNull(),
    displayId: integer("display_id").notNull(),
    customDisplayId: text("custom_display_id"),
    regionId: text("region_id").references(() => region.id, {
      onDelete: "set null",
    }),
    customerId: text("customer_id").references(() => customer.id, {
      onDelete: "set null",
    }),
    salesChannelId: text("sales_channel_id").references(() => salesChannel.id, {
      onDelete: "set null",
    }),
    version: integer("version").default(1).notNull(),
    status: text("status").$type<OrderStatus>().default("pending").notNull(),
    paymentStatus: text("payment_status")
      .$type<OrderPaymentStatus>()
      .default("not_paid")
      .notNull(),
    fulfillmentStatus: text("fulfillment_status")
      .$type<OrderFulfillmentStatus>()
      .default("not_fulfilled")
      .notNull(),
    isDraftOrder: integer("is_draft_order", { mode: "boolean" })
      .default(false)
      .notNull(),
    email: text("email"),
    currencyCode: text("currency_code")
      .notNull()
      .references(() => currency.code),
    locale: text("locale"),
    noNotification: integer("no_notification", { mode: "boolean" }),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
    /**
     * Bearer token for guest order reads. Checkout returns it once; storefront
     * order retrieval requires either this token or a matching customer login.
     */
    guestToken: text("guest_token"),
    canceledAt: integer("canceled_at", { mode: "timestamp_ms" }),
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
    uniqueIndex("uq_order_store_cart")
      .on(table.storeId, table.cartId)
      .where(sql`deleted_at is null`),
    uniqueIndex("uq_order_store_display_id")
      .on(table.storeId, table.displayId)
      .where(sql`deleted_at is null`),
    uniqueIndex("uq_order_store_custom_display_id")
      .on(table.storeId, table.customDisplayId)
      .where(sql`deleted_at is null and custom_display_id is not null`),
    uniqueIndex("uq_order_store_guest_token")
      .on(table.storeId, table.guestToken)
      .where(sql`guest_token is not null`),
    index("ix_order_store_id").on(table.storeId),
    index("ix_order_customer_id").on(table.customerId),
    index("ix_order_status").on(table.status),
    index("ix_order_deleted_at").on(table.deletedAt),
    index("ix_order_store_created").on(
      table.storeId,
      table.deletedAt,
      table.createdAt
    ),
    index("ix_order_store_status_created").on(
      table.storeId,
      table.status,
      table.createdAt
    ),
    index("ix_order_store_customer_created").on(
      table.storeId,
      table.customerId,
      table.createdAt
    ),
  ]
);

export const orderAddress = sqliteTable(
  "order_address",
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
  },
  (table) => [index("ix_order_address_store_id").on(table.storeId)]
);

export const orderLineItem = sqliteTable(
  "order_line_item",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    subtitle: text("subtitle"),
    thumbnail: text("thumbnail"),
    quantity: integer("quantity").notNull(),
    variantId: text("variant_id"),
    productId: text("product_id"),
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
  },
  (table) => [
    index("ix_order_line_item_order_id").on(table.orderId),
    index("ix_order_line_item_variant_id").on(table.variantId),
  ]
);

export const orderItem = sqliteTable(
  "order_item",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    itemId: text("item_id")
      .notNull()
      .references(() => orderLineItem.id, { onDelete: "cascade" }),
    version: integer("version").default(1).notNull(),
    unitPrice: integer("unit_price").notNull(),
    compareAtUnitPrice: integer("compare_at_unit_price"),
    quantity: integer("quantity").notNull(),
    fulfilledQuantity: integer("fulfilled_quantity").default(0).notNull(),
    deliveredQuantity: integer("delivered_quantity").default(0).notNull(),
    shippedQuantity: integer("shipped_quantity").default(0).notNull(),
    returnRequestedQuantity: integer("return_requested_quantity")
      .default(0)
      .notNull(),
    returnReceivedQuantity: integer("return_received_quantity")
      .default(0)
      .notNull(),
    returnDismissedQuantity: integer("return_dismissed_quantity")
      .default(0)
      .notNull(),
    writtenOffQuantity: integer("written_off_quantity").default(0).notNull(),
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
    uniqueIndex("uq_order_item_order_version").on(
      table.orderId,
      table.itemId,
      table.version
    ),
    index("ix_order_item_order_id").on(table.orderId),
  ]
);

export const orderSummary = sqliteTable(
  "order_summary",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    version: integer("version").default(1).notNull(),
    totals: text("totals", { mode: "json" })
      .$type<TotalsSnapshot>()
      .notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_order_summary_order_version").on(
      table.orderId,
      table.version
    ),
  ]
);

export const orderShippingMethod = sqliteTable(
  "order_shipping_method",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    amount: integer("amount").notNull(),
    isTaxInclusive: integer("is_tax_inclusive", { mode: "boolean" })
      .default(false)
      .notNull(),
    isCustomAmount: integer("is_custom_amount", { mode: "boolean" })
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
  },
  (table) => [
    index("ix_order_shipping_method_order_id").on(table.orderId),
  ]
);

export const orderShipping = sqliteTable(
  "order_shipping",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    version: integer("version").default(1).notNull(),
    shippingMethodId: text("shipping_method_id")
      .notNull()
      .references(() => orderShippingMethod.id, { onDelete: "cascade" }),
  },
  (table) => [
    uniqueIndex("uq_order_shipping_order_version_method").on(
      table.orderId,
      table.version,
      table.shippingMethodId
    ),
  ]
);

export const orderLineItemAdjustment = sqliteTable(
  "order_line_item_adjustment",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    itemId: text("item_id")
      .notNull()
      .references(() => orderLineItem.id, { onDelete: "cascade" }),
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
  },
  (table) => [
    index("ix_order_line_item_adjustment_item_id").on(table.itemId),
  ]
);

export const orderLineItemTaxLine = sqliteTable(
  "order_line_item_tax_line",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    itemId: text("item_id")
      .notNull()
      .references(() => orderLineItem.id, { onDelete: "cascade" }),
    description: text("description"),
    code: text("code"),
    rate: real("rate").default(0).notNull(),
    providerId: text("provider_id"),
    taxRateId: text("tax_rate_id"),
    data: text("data", { mode: "json" }).$type<TaxLineData>(),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
  },
  (table) => [index("ix_order_line_item_tax_line_item_id").on(table.itemId)]
);

export const orderShippingMethodAdjustment = sqliteTable(
  "order_shipping_method_adjustment",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    shippingMethodId: text("shipping_method_id")
      .notNull()
      .references(() => orderShippingMethod.id, { onDelete: "cascade" }),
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
  },
  (table) => [
    index("ix_order_shipping_method_adjustment_method_id").on(
      table.shippingMethodId
    ),
  ]
);

export const orderShippingMethodTaxLine = sqliteTable(
  "order_shipping_method_tax_line",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    shippingMethodId: text("shipping_method_id")
      .notNull()
      .references(() => orderShippingMethod.id, { onDelete: "cascade" }),
    description: text("description"),
    code: text("code"),
    rate: real("rate").default(0).notNull(),
    providerId: text("provider_id"),
    taxRateId: text("tax_rate_id"),
    data: text("data", { mode: "json" }).$type<TaxLineData>(),
    metadata: text("metadata", { mode: "json" }).$type<
      Metadata
    >(),
  },
  (table) => [
    index("ix_order_shipping_method_tax_line_method_id").on(
      table.shippingMethodId
    ),
  ]
);

export const orderTransaction = sqliteTable(
  "order_transaction",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    orderId: text("order_id")
      .notNull()
      .references(() => order.id, { onDelete: "cascade" }),
    version: integer("version").default(1).notNull(),
    amount: integer("amount").notNull(),
    currencyCode: text("currency_code")
      .notNull()
      .references(() => currency.code),
    reference: text("reference"),
    referenceId: text("reference_id"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index("ix_order_transaction_order_id").on(table.orderId)]
);
