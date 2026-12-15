import { sql } from "drizzle-orm";
import {
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type {
  CustomerSegmentRuleField,
  CustomerSegmentRuleOperator,
} from "@edgecart/contract";
import { store } from "./store";

export interface SegmentRuleCondition {
  field: CustomerSegmentRuleField;
  operator: CustomerSegmentRuleOperator;
  /** Omitted for `exists`. */
  value?: unknown;
}

export interface SegmentRuleGroup {
  match: "all" | "any";
  conditions: Array<SegmentRuleCondition | SegmentRuleGroup>;
}

export type SegmentRules = SegmentRuleGroup;

/**
 * Dynamic customer segments. Rules are stored as JSON and compiled to
 * parameterized SQL by the sales package.
 */
export const customerSegment = sqliteTable(
  "customer_segment",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    rules: text("rules", { mode: "json" }).$type<SegmentRules>().notNull(),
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
    uniqueIndex("uq_customer_segment_name")
      .on(table.storeId, table.name)
      .where(sql`deleted_at is null`),
  ]
);
