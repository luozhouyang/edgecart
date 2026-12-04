import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { store } from "./store";
import type { Metadata, TranslationEntityType } from "@edgecart/contract";

/**
 * Localized field overrides for storefront entities. Translations are applied
 * on read when `x-medusa-locale` (or a `locale` query) is present.
 */

export const TRANSLATION_ENTITY_TYPES = [
  "product",
  "product_variant",
  "product_collection",
  "product_category",
] as const satisfies readonly TranslationEntityType[];

type AssertNever<T extends never> = T;
type _TranslationEntityTypesCovered = AssertNever<
  Exclude<TranslationEntityType, (typeof TRANSLATION_ENTITY_TYPES)[number]>
>;

export const translation = sqliteTable(
  "translation",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    entityType: text("entity_type")
      .$type<TranslationEntityType>()
      .notNull(),
    entityId: text("entity_id").notNull(),
    locale: text("locale").notNull(),
    field: text("field").notNull(),
    value: text("value").notNull(),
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
    uniqueIndex("uq_translation_entity_locale_field").on(
      table.storeId,
      table.entityType,
      table.entityId,
      table.locale,
      table.field
    ),
    index("ix_translation_entity").on(
      table.storeId,
      table.entityType,
      table.entityId
    ),
    index("ix_translation_locale").on(table.storeId, table.locale),
  ]
);
