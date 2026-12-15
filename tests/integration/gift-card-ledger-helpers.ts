import {
  assertGiftCardUsable,
  CommerceError,
  errorMatchesConstraint,
  getGiftCardRow,
  giftCard,
  giftCardTransaction,
  ID_PREFIX,
  isUniqueViolation,
  newId,
} from "../../packages/commerce/src/index.ts";
import type {
  CommerceDatabase,
  GiftCardTransactionRow,
} from "../../packages/commerce/src/index.ts";
import type { Metadata } from "@edgecart/contract";
import { and, eq, isNull, sql } from "drizzle-orm";

/**
 * Test-only ledger mutator used by the gift-card ledger/admin/issuance tests
 * to exercise the CAS + `changes()` batch pattern and the 0043 consistency
 * trigger. Production code writes gift-card ledger rows through the issuance,
 * admin and redemption flows; this helper is intentionally not exported from
 * the commerce facade.
 */
export type GiftCardLedgerTransactionType = GiftCardTransactionRow["type"];

export interface ApplyGiftCardLedgerInput {
  storeId: string;
  giftCardId: string;
  type: GiftCardLedgerTransactionType;
  /** Signed minor units: negative debits, positive credits. */
  amount: number;
  /**
   * When set, a retry with the same key replays the original row instead of
   * moving the balance again.
   */
  idempotencyKey?: string | null;
  orderId?: string | null;
  paymentId?: string | null;
  /** When set, the card currency must match (prevents cross-currency spend). */
  currencyCode?: string | null;
  metadata?: Metadata | null;
}

export interface GiftCardLedgerResult {
  id: string;
  giftCardId: string;
  type: GiftCardLedgerTransactionType;
  amount: number;
  balanceAfter: number;
  /** True when an idempotency key replayed an existing transaction. */
  replayed: boolean;
}

function assertLedgerAmount(
  type: GiftCardLedgerTransactionType,
  amount: number
): void {
  if (!Number.isInteger(amount)) {
    throw new CommerceError("invalid_data", "Gift card amount must be an integer");
  }
  if (type === "issue" && amount <= 0) {
    throw new CommerceError("invalid_data", "Issue amount must be positive");
  }
  if (type === "redeem" && amount >= 0) {
    throw new CommerceError("invalid_data", "Redeem amount must be negative");
  }
  if (type === "refund" && amount <= 0) {
    throw new CommerceError("invalid_data", "Refund amount must be positive");
  }
  if (type === "adjust" && amount === 0) {
    throw new CommerceError("invalid_data", "Adjustment amount must be non-zero");
  }
  if (type === "disable" && amount !== 0) {
    throw new CommerceError("invalid_data", "Disable entries must have a zero amount");
  }
  if ((type === "enable" || type === "extend_expiry") && amount !== 0) {
    throw new CommerceError(
      "invalid_data",
      "Enable and expiry entries must have a zero amount"
    );
  }
}

function replayResult(row: GiftCardTransactionRow): GiftCardLedgerResult {
  return {
    id: row.id,
    giftCardId: row.giftCardId,
    type: row.type,
    amount: row.amount,
    balanceAfter: row.balanceAfter,
    replayed: true,
  };
}

async function findTransactionByIdempotencyKey(
  db: CommerceDatabase,
  storeId: string,
  idempotencyKey: string
): Promise<GiftCardTransactionRow | null> {
  const [row] = await db
    .select()
    .from(giftCardTransaction)
    .where(
      and(
        eq(giftCardTransaction.storeId, storeId),
        eq(giftCardTransaction.idempotencyKey, idempotencyKey)
      )
    )
    .limit(1);
  return row ?? null;
}

function assertReplayMatches(
  row: GiftCardTransactionRow,
  input: ApplyGiftCardLedgerInput
): void {
  if (
    row.giftCardId !== input.giftCardId ||
    row.type !== input.type ||
    row.amount !== input.amount
  ) {
    throw new CommerceError(
      "conflict",
      "Idempotency key was already used for a different gift card operation"
    );
  }
}

function giftCardConstraintError<T>(error: T): CommerceError | null {
  if (errorMatchesConstraint(error, "gift_card_balance_mismatch")) {
    return new CommerceError(
      "invalid_data",
      "Gift card balance changed concurrently; retry the operation",
      "gift_card_conflict"
    );
  }
  if (errorMatchesConstraint(error, "gift_card_balance_negative")) {
    return new CommerceError(
      "invalid_data",
      "Gift card balance is insufficient",
      "gift_card_insufficient_balance"
    );
  }
  return null;
}

/**
 * Applies one signed movement to a card and records the ledger row in the
 * same D1 batch.
 *
 * The UPDATE is guarded on the observed balance, status and expiry, and the
 * ledger row is inserted with `INSERT ... SELECT ... WHERE changes() = 1`.
 * Without that second guard a lost CAS race would still insert a ledger row
 * whose `balance_after` coincidentally equals the winner's post-state (the
 * 0043 trigger would pass), silently reporting success without moving money.
 * The batch results are checked after commit too, so a zero-row update throws
 * `conflict` instead of being reported as success.
 */
export async function applyGiftCardLedger(
  db: CommerceDatabase,
  input: ApplyGiftCardLedgerInput
): Promise<GiftCardLedgerResult> {
  assertLedgerAmount(input.type, input.amount);

  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey) {
    const existing = await findTransactionByIdempotencyKey(
      db,
      input.storeId,
      idempotencyKey
    );
    if (existing) {
      assertReplayMatches(existing, input);
      return replayResult(existing);
    }
  }

  const card = await getGiftCardRow(db, input.storeId, input.giftCardId);
  assertGiftCardUsable(card);

  if (input.currencyCode && input.currencyCode !== card.currencyCode) {
    throw new CommerceError("invalid_data", "Gift card currency mismatch");
  }

  const nextBalance = card.balance + input.amount;
  if (nextBalance < 0) {
    throw new CommerceError("invalid_data", "Gift card balance is insufficient");
  }

  const id = newId(ID_PREFIX.giftCardTransaction);
  const now = new Date();
  const metadataJson = input.metadata ? JSON.stringify(input.metadata) : null;

  try {
    const [updateResult, insertResult] = await db.batch([
      db
        .update(giftCard)
        .set({
          balance: sql`${giftCard.balance} + ${input.amount}`,
          updatedAt: now,
        })
        .where(
          and(
            eq(giftCard.storeId, input.storeId),
            eq(giftCard.id, input.giftCardId),
            eq(giftCard.status, "active"),
            isNull(giftCard.deletedAt),
            sql`${giftCard.balance} = ${card.balance}`,
            sql`${giftCard.balance} + ${input.amount} >= 0`,
            sql`(${giftCard.expiresAt} is null or ${giftCard.expiresAt} > ${now.getTime()})`
          )
        ),
      // Only write the ledger row when the guarded UPDATE actually matched.
      // A plain insert would pass the 0043 consistency trigger whenever the
      // loser's computed balance_after equals the winner's post-state.
      // The SELECT must list columns in table order (drizzle omits no columns).
      db.insert(giftCardTransaction).select(sql`
        SELECT
          ${id}, ${input.storeId}, ${input.giftCardId},
          ${input.orderId ?? null}, ${input.paymentId ?? null},
          ${input.type}, ${input.amount}, ${nextBalance},
          ${idempotencyKey}, ${metadataJson},
          (unixepoch() * 1000)
        WHERE changes() = 1
      `),
    ]);

    if ((insertResult.meta.changes ?? 0) !== 1) {
      // The guard matched no row (concurrent movement, disable or expiry).
      if (idempotencyKey) {
        const existing = await findTransactionByIdempotencyKey(
          db,
          input.storeId,
          idempotencyKey
        );
        if (existing) {
          assertReplayMatches(existing, input);
          return replayResult(existing);
        }
      }
      throw new CommerceError(
        "conflict",
        "Gift card balance changed concurrently; retry the operation",
        "gift_card_conflict"
      );
    }

    if ((updateResult.meta.changes ?? 0) !== 1) {
      // Unreachable when changes() follows the UPDATE, but never report a
      // balance movement that did not go through the ledger as success.
      throw new CommerceError(
        "unexpected_state",
        "Gift card ledger guard failed after committing a balance update",
        "gift_card_guard_failed"
      );
    }
  } catch (error) {
    const constraint = giftCardConstraintError(error);
    if (constraint) {
      throw constraint;
    }
    if (idempotencyKey && isUniqueViolation(error)) {
      // A concurrent request with the same key won the race; replay it.
      const existing = await findTransactionByIdempotencyKey(
        db,
        input.storeId,
        idempotencyKey
      );
      if (existing) {
        assertReplayMatches(existing, input);
        return replayResult(existing);
      }
    }
    throw error;
  }

  return {
    id,
    giftCardId: input.giftCardId,
    type: input.type,
    amount: input.amount,
    balanceAfter: nextBalance,
    replayed: false,
  };
}
