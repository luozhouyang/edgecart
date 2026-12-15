import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { product } from "./catalog";
import { store } from "./store";

/**
 * Localized product search documents.
 *
 * `product_search_doc` maps a product + locale to a stable integer doc id.
 * The base document uses `locale = ''`; translated documents use the target
 * locale code. `product_search_doc_content` stores the last indexed column
 * values per doc id so the contentless FTS5 table can remove stale terms with
 * its documented `'delete'` maintenance command.
 *
 * The FTS5 virtual table `product_search_localized` (columns title,
 * subtitle, description, handle; `content = ''`; tokenizer
 * `porter` tokenizer) is not representable in Drizzle and is created by the
 * SQL migration. Its rowid is `product_search_doc.id`. Base rows are kept in
 * sync by product triggers; locale rows are maintained by the application
 * translate/rebuild path.
 *
 * The product foreign key deliberately does not cascade: product DELETE
 * triggers must read the stored content to issue FTS5 `'delete'` commands
 * before deleting the doc/content rows.
 */
export const productSearchDoc = sqliteTable(
  "product_search_doc",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => product.id),
    /** Empty string is the base document; otherwise the locale code. */
    locale: text("locale").default("").notNull(),
  },
  (table) => [
    uniqueIndex("uq_product_search_doc_store_product_locale").on(
      table.storeId,
      table.productId,
      table.locale
    ),
    index("ix_product_search_doc_store_locale").on(
      table.storeId,
      table.locale
    ),
  ]
);

export const productSearchDocContent = sqliteTable(
  "product_search_doc_content",
  {
    rowid: integer("rowid")
      .primaryKey()
      .references(() => productSearchDoc.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    subtitle: text("subtitle").notNull(),
    description: text("description").notNull(),
    handle: text("handle").notNull(),
  }
);
