import {
  errorMatchesConstraint,
  giftCardTransaction,
  giftCard,
  ID_PREFIX,
  newId,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import type { BatchItem } from "drizzle-orm/batch";
import { sql } from "drizzle-orm";

/**
 * Internal purchase-card guards shared by the payment refund paths. This
 * module is intentionally not re-exported from the package index.
 */

export function isGiftCardBalanceGuardError(error: unknown): boolean {
  return (
    errorMatchesConstraint(error, "gift_card_balance_mismatch") ||
    errorMatchesConstraint(error, "gift_card_balance_negative")
  );
}

/**
 * Builds a statement that aborts the enclosing batch with a ledger-trigger
 * constraint error only when the order has a consumed purchased gift card
 * (balance different from face value or a nonzero redeem/adjust entry). When the
 * order's cards are unused the SELECT inserts nothing, so the statement is an
 * atomic commit-time guard against a concurrent redemption racing a local
 * refund. Callers map the abort to `gift_card_already_redeemed` after checking
 * the now-committed consumed state.
 */
export function buildGiftCardPurchaseUnusedGuardStatement(
  db: CommerceDatabase,
  storeId: string,
  orderId: string
): BatchItem<"sqlite"> {
  const guardId = newId(ID_PREFIX.giftCardTransaction);
  return db.insert(giftCardTransaction).select(sql`
    SELECT
      ${guardId},
      ${storeId},
      (
        SELECT g.id FROM ${giftCard} g
        WHERE g.store_id = ${storeId}
          AND g.order_id = ${orderId}
          AND g.line_item_id IS NOT NULL
          AND g.sequence IS NOT NULL
          AND g.deleted_at IS NULL
          AND (
            g.balance != g.initial_amount
            OR EXISTS (
              SELECT 1 FROM gift_card_transaction t
              WHERE t.store_id = g.store_id
                AND t.gift_card_id = g.id
                AND t.type IN ('redeem', 'adjust')
                AND t.amount != 0
            )
          )
        LIMIT 1
      ),
      ${orderId},
      ${null},
      'disable',
      0,
      -1,
      ${null},
      ${null},
      (unixepoch() * 1000)
    WHERE EXISTS (
      SELECT 1 FROM ${giftCard} g
      WHERE g.store_id = ${storeId}
        AND g.order_id = ${orderId}
        AND g.line_item_id IS NOT NULL
        AND g.sequence IS NOT NULL
        AND g.deleted_at IS NULL
        AND (
          g.balance != g.initial_amount
          OR EXISTS (
            SELECT 1 FROM gift_card_transaction t
            WHERE t.store_id = g.store_id
              AND t.gift_card_id = g.id
              AND t.type IN ('redeem', 'adjust')
              AND t.amount != 0
          )
        )
    )
  `);
}