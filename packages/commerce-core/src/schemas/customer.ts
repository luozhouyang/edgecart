import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { store } from "./store";
import type { Metadata } from "@edgecart/contract";

/**
 * Buyer identity. Deliberately separate from Better Auth's `user`: `user` is a
 * platform/admin account, `customer` is a buyer inside one store.
 */
export const customer = sqliteTable(
  "customer",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    companyName: text("company_name"),
    firstName: text("first_name"),
    lastName: text("last_name"),
    /** Stored lowercase; uniqueness is enforced per store. */
    email: text("email"),
    phone: text("phone"),
    hasAccount: integer("has_account", { mode: "boolean" })
      .default(false)
      .notNull(),
    createdBy: text("created_by"),
    /**
     * Optional link to a Better Auth user. The ID format is not assumed.
     */
    authUserId: text("auth_user_id"),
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
    uniqueIndex("uq_customer_store_email")
      .on(table.storeId, table.email)
      .where(sql`deleted_at is null and email is not null`),
    uniqueIndex("uq_customer_store_auth_user")
      .on(table.storeId, table.authUserId)
      .where(sql`deleted_at is null and auth_user_id is not null`),
    index("ix_customer_store_id").on(table.storeId),
    index("ix_customer_deleted_at").on(table.deletedAt),
  ]
);

export const customerGroup = sqliteTable(
  "customer_group",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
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
    index("ix_customer_group_store_id").on(table.storeId),
    index("ix_customer_group_deleted_at").on(table.deletedAt),
  ]
);

export const customerGroupCustomer = sqliteTable(
  "customer_group_customer",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    customerGroupId: text("customer_group_id")
      .notNull()
      .references(() => customerGroup.id, { onDelete: "cascade" }),
    customerId: text("customer_id")
      .notNull()
      .references(() => customer.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_customer_group_customer").on(
      table.customerGroupId,
      table.customerId
    ),
    index("ix_customer_group_customer_group_id").on(table.customerGroupId),
    index("ix_customer_group_customer_customer_id").on(table.customerId),
    index("ix_customer_group_customer_store_id").on(table.storeId),
  ]
);

export const customerAddress = sqliteTable(
  "customer_address",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    customerId: text("customer_id")
      .notNull()
      .references(() => customer.id, { onDelete: "cascade" }),
    addressName: text("address_name"),
    isDefaultShipping: integer("is_default_shipping", { mode: "boolean" })
      .default(false)
      .notNull(),
    isDefaultBilling: integer("is_default_billing", { mode: "boolean" })
      .default(false)
      .notNull(),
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
    uniqueIndex("uq_customer_default_shipping")
      .on(table.customerId)
      .where(sql`deleted_at is null and is_default_shipping = 1`),
    uniqueIndex("uq_customer_default_billing")
      .on(table.customerId)
      .where(sql`deleted_at is null and is_default_billing = 1`),
    index("ix_customer_address_customer_id").on(table.customerId),
    index("ix_customer_address_store_id").on(table.storeId),
  ]
);
