import { sql } from "drizzle-orm";
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { Metadata } from "@edgecart/contract";
import { currency } from "./currency";
import { customer } from "./customer";
import { order } from "./order";
import { payment } from "./payment";
import { store } from "./store";

/**
 * Gift cards and their balance ledger.
 *
 * Only a per-store SHA-256 hash of the normalized code is stored; the
 * plaintext (or its optional AES-GCM ciphertext) never appears in the ledger.
 * Balance changes are guarded UPDATEs, and a trigger on the ledger enforces
 * that `balance_after` equals the card's balance at insert time.
 */

export const giftCard = sqliteTable(
  "gift_card",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    /** SHA-256 of `storeId:normalizedCode`; never the plaintext. */
    codeHash: text("code_hash").notNull(),
    codeLast4: text("code_last4").notNull(),
    /** Optional AES-GCM ciphertext when `GIFT_CARD_ENCRYPTION_KEY` is set. */
    codeCiphertext: text("code_ciphertext"),
    currencyCode: text("currency_code")
      .notNull()
      .references(() => currency.code),
    /** Integer minor units. */
    initialAmount: integer("initial_amount").notNull(),
    balance: integer("balance").notNull(),
    status: text("status").$type<"active" | "disabled">().default("active").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    customerId: text("customer_id").references(() => customer.id, {
      onDelete: "set null",
    }),
    orderId: text("order_id").references(() => order.id, {
      onDelete: "set null",
    }),
    /** Purchase source: one card per unit of an `isGiftcard` line item. */
    lineItemId: text("line_item_id"),
    sequence: integer("sequence"),
    metadata: text("metadata", { mode: "json" }).$type<Metadata>(),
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
    uniqueIndex("uq_gift_card_code")
      .on(table.storeId, table.codeHash)
      .where(sql`deleted_at is null`),
    uniqueIndex("uq_gift_card_purchase_unit")
      .on(table.orderId, table.lineItemId, table.sequence)
      .where(sql`order_id is not null and line_item_id is not null and sequence is not null`),
    index("ix_gift_card_store_status").on(
      table.storeId,
      table.status,
      table.createdAt
    ),
  ]
);

export const giftCardTransaction = sqliteTable(
  "gift_card_transaction",
  {
    id: text("id").primaryKey().notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => store.id, { onDelete: "cascade" }),
    giftCardId: text("gift_card_id")
      .notNull()
      .references(() => giftCard.id, { onDelete: "cascade" }),
    orderId: text("order_id").references(() => order.id, {
      onDelete: "set null",
    }),
    paymentId: text("payment_id").references(() => payment.id, {
      onDelete: "set null",
    }),
    type: text("type")
      .$type<
        "issue" | "redeem" | "refund" | "adjust" | "disable" | "enable" | "extend_expiry"
      >()
      .notNull(),
    /** Signed minor units: negative debits, positive credits. */
    amount: integer("amount").notNull(),
    balanceAfter: integer("balance_after").notNull(),
    idempotencyKey: text("idempotency_key"),
    metadata: text("metadata", { mode: "json" }).$type<Metadata>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .default(sql`(unixepoch() * 1000)`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("uq_gift_card_tx_idem")
      .on(table.storeId, table.idempotencyKey)
      .where(sql`idempotency_key is not null`),
    index("ix_gift_card_tx_card").on(table.giftCardId, table.createdAt),
  ]
);

export type GiftCardRow = typeof giftCard.$inferSelect;
export type GiftCardTransactionRow = typeof giftCardTransaction.$inferSelect;
