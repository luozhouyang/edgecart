import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const currency = sqliteTable("currency", {
  code: text("code").primaryKey().notNull(),
  symbol: text("symbol").notNull(),
  symbolNative: text("symbol_native").notNull(),
  name: text("name").notNull(),
  decimalDigits: integer("decimal_digits").default(0).notNull(),
  rounding: integer("rounding").default(0).notNull(),
});
