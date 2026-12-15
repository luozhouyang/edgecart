import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { store } from "./store";
import type {
  MetafieldOwnerType,
  MetafieldType,
  MetafieldValidations,
  MetafieldValue,
} from "../metafield/validation";

export const metafieldDefinition = sqliteTable(
  "metafield_definition",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    ownerType: text("owner_type").$type<MetafieldOwnerType>().notNull(),
    namespace: text("namespace").notNull(),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    type: text("type").$type<MetafieldType>().notNull(),
    validations: text("validations", { mode: "json" }).$type<
      MetafieldValidations
    >(),
    storefrontVisibility: text("storefront_visibility")
      .$type<"none" | "public">()
      .default("none")
      .notNull(),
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
    uniqueIndex("uq_mfdef_owner_key")
      .on(
        table.storeId,
        table.ownerType,
        table.namespace,
        table.key
      )
      .where(sql`deleted_at is null`),
    index("ix_mfdef_store_owner").on(table.storeId, table.ownerType),
  ]
);

export const metafield = sqliteTable(
  "metafield",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    definitionId: text("definition_id")
      .notNull()
      .references(() => metafieldDefinition.id, { onDelete: "cascade" }),
    ownerType: text("owner_type").$type<MetafieldOwnerType>().notNull(),
    ownerId: text("owner_id").notNull(),
    value: text("value", { mode: "json" }).$type<MetafieldValue>().notNull(),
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
    uniqueIndex("uq_metafield_definition_owner")
      .on(table.definitionId, table.ownerId)
      .where(sql`deleted_at is null`),
    index("ix_metafield_owner").on(
      table.storeId,
      table.ownerType,
      table.ownerId
    ),
  ]
);
