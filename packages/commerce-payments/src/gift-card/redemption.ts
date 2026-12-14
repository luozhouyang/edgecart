import {
  CommerceError,
  ID_PREFIX,
  capture,
  errorMatchesConstraint,
  giftCard,
  giftCardTransaction,
  isUniqueViolation,
  newId,
  payment,
  paymentCollection,
  paymentSession,
} from "@edgecart/commerce-core";
import type { CommerceDatabase } from "@edgecart/commerce-core";
import { getCartForStore } from "@edgecart/commerce-cart";
import type { CartDTO } from "@edgecart/contract";
import type { BatchItem } from "drizzle-orm/batch";
import { and, asc, eq, isNull, inArray, sql } from "drizzle-orm";
import { createPaymentCollectionForStore } from "../payment/sessions";
import { findGiftCardByCode, getGiftCardRow } from "./ledger";

/**
 * Wallet-style tender recorded on the cart's payment collection. It is a
 * payment provider id for bookkeeping only and is deliberately absent from
 * `/store/payment-providers`: no session is ever created for it.
 */
export const GIFT_CARD_PAYMENT_PROVIDER_ID = "gift_card";

/** Payment sessions that reserve the collection's remaining amount. */
const ACTIVE_PAYMENT_SESSION_STATUSES = [
  "pending",
  "requires_more",
  "pending_authorization",
] as const;

export interface ApplyGiftCardToCartInput {
  code: string;
  /**
   * Amount to apply in minor units. Defaults to everything left on the cart;
   * always capped by the card balance and the cart's remaining amount.
   */
  amount?: number;
  /** Replays the original redemption instead of moving the balance again. */
  idempotencyKey?: string;
}

function assertStorefrontCart(cart: CartDTO): void {
  if (
    cart.metadata.draftOrder === true ||
    cart.metadata.orderEdit === true
  ) {
    // Draft-order and order-edit carts are admin-only; answer exactly like a
    // missing cart so a storefront caller cannot discover them by id.
    throw new CommerceError("not_found", "Cart not found");
  }
}

function assertCartOpen(cart: CartDTO): void {
  if (cart.completedAt) {
    throw new CommerceError("conflict", "Cart is already completed");
  }
}

function normalizeRequestedAmount(amount: number | undefined): number | undefined {
  if (amount === undefined) {
    return undefined;
  }
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new CommerceError(
      "invalid_data",
      "Gift card amount must be a positive integer"
    );
  }
  return amount;
}

async function findTransactionByIdempotencyKey(
  db: CommerceDatabase,
  storeId: string,
  idempotencyKey: string
) {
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

function giftCardConstraintError(error: unknown): CommerceError | null {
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
 * Applies a gift card to an open storefront cart.
 *
 * The card is charged immediately (payment + capture) and the collection's
 * authorized/captured counters move in the same D1 batch as the guarded
 * balance decrement and its ledger row, so the card and the cart can never
 * disagree. `CartDTO.total` keeps its merchandise/shipping meaning; callers
 * subtract `giftCardTotal` to get the amount still due.
 */
export async function applyGiftCardToCart(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  input: ApplyGiftCardToCartInput
): Promise<CartDTO> {
  const cart = await getCartForStore(db, storeId, cartId);
  assertStorefrontCart(cart);
  assertCartOpen(cart);

  const requestedAmount = normalizeRequestedAmount(input.amount);
  const card = await findGiftCardByCode(db, storeId, input.code);

  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey) {
    const existing = await findTransactionByIdempotencyKey(
      db,
      storeId,
      idempotencyKey
    );
    if (existing) {
      if (existing.type !== "redeem" || existing.giftCardId !== card.id) {
        throw new CommerceError(
          "conflict",
          "Idempotency key was already used for a different gift card operation"
        );
      }
      return await getCartForStore(db, storeId, cartId);
    }
  }

  if (card.currencyCode !== cart.currencyCode) {
    throw new CommerceError("invalid_data", "Gift card currency mismatch");
  }

  const remaining = cart.total - cart.giftCardTotal;
  const amount = Math.min(
    requestedAmount ?? remaining,
    card.balance,
    remaining
  );
  if (amount <= 0) {
    throw new CommerceError(
      "invalid_data",
      remaining <= 0
        ? "Nothing left to apply"
        : "Gift card balance is insufficient"
    );
  }

  const collection = await createPaymentCollectionForStore(db, storeId, {
    cartId,
  });
  if (collection.status === "canceled" || collection.status === "failed") {
    throw new CommerceError(
      "conflict",
      `Payment collection is ${collection.status}`
    );
  }

  // v1 keeps provider sessions and gift cards mutually exclusive for a
  // checkout: a pending intent was minted for the full remaining amount and
  // would now overcharge. The storefront clears/rebuilds the session first.
  const [activeSession] = await db
    .select({ id: paymentSession.id })
    .from(paymentSession)
    .where(
      and(
        eq(paymentSession.storeId, storeId),
        eq(paymentSession.paymentCollectionId, collection.id),
        inArray(paymentSession.status, [
          ...ACTIVE_PAYMENT_SESSION_STATUSES,
        ])
      )
    )
    .limit(1);
  if (activeSession) {
    throw new CommerceError(
      "conflict",
      "Clear the active payment session before applying a gift card",
      "active_payment_session"
    );
  }

  const paymentId = newId(ID_PREFIX.payment);
  const now = new Date();
  const balanceAfter = card.balance - amount;

  const statements: [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]] = [
    db.insert(payment).values({
      id: paymentId,
      storeId,
      paymentCollectionId: collection.id,
      amount,
      currencyCode: cart.currencyCode,
      providerId: GIFT_CARD_PAYMENT_PROVIDER_ID,
      metadata: { giftCardId: card.id },
      capturedAt: now,
    }),
    db.insert(capture).values({
      id: newId(ID_PREFIX.capture),
      storeId,
      paymentId,
      amount,
      metadata: { provider: GIFT_CARD_PAYMENT_PROVIDER_ID, source: "redemption" },
    }),
    db
      .update(paymentCollection)
      .set({
        authorizedAmount: sql`${paymentCollection.authorizedAmount} + ${amount}`,
        capturedAmount: sql`${paymentCollection.capturedAmount} + ${amount}`,
        completedAt: sql`CASE
          WHEN ${paymentCollection.capturedAmount} + ${amount} >= ${paymentCollection.amount}
          THEN ${now.getTime()}
          ELSE ${paymentCollection.completedAt}
        END`,
        status: sql`CASE
          WHEN ${paymentCollection.capturedAmount} + ${amount} >= ${paymentCollection.amount}
          THEN 'completed'
          ELSE 'partially_captured'
        END`,
      })
      .where(
        and(
          eq(paymentCollection.id, collection.id),
          eq(paymentCollection.storeId, storeId)
        )
      ),
    db
      .update(giftCard)
      .set({
        balance: sql`${giftCard.balance} - ${amount}`,
        updatedAt: now,
      })
      .where(
        and(
          eq(giftCard.storeId, storeId),
          eq(giftCard.id, card.id),
          eq(giftCard.status, "active"),
          isNull(giftCard.deletedAt),
          // Compare-and-set: a concurrent redemption makes this match zero
          // rows and the ledger trigger aborts the whole batch.
          sql`${giftCard.balance} = ${card.balance}`,
          sql`(${giftCard.expiresAt} is null or ${giftCard.expiresAt} > ${now.getTime()})`
        )
      ),
    db.insert(giftCardTransaction).values({
      id: newId(ID_PREFIX.giftCardTransaction),
      storeId,
      giftCardId: card.id,
      paymentId,
      type: "redeem",
      amount: -amount,
      balanceAfter,
      idempotencyKey,
      metadata: { paymentCollectionId: collection.id },
    }),
  ];

  try {
    await db.batch(statements);
  } catch (error) {
    if (idempotencyKey && isUniqueViolation(error)) {
      // A concurrent request with the same key won; its batch committed and
      // this one rolled back.
      const existing = await findTransactionByIdempotencyKey(
        db,
        storeId,
        idempotencyKey
      );
      if (existing) {
        if (existing.type !== "redeem" || existing.giftCardId !== card.id) {
          throw new CommerceError(
            "conflict",
            "Idempotency key was already used for a different gift card operation"
          );
        }
        return await getCartForStore(db, storeId, cartId);
      }
    }
    const constraint = giftCardConstraintError(error);
    if (constraint) {
      throw constraint;
    }
    throw error;
  }

  return await getCartForStore(db, storeId, cartId);
}

/**
 * Removes every active gift-card tender for `giftCardId` from the cart.
 *
 * The card is credited back and a `refund` ledger row is written in the same
 * batch that cancels the payment and rolls the collection counters back;
 * repeating the call is a no-op.
 */
export async function removeGiftCardFromCart(
  db: CommerceDatabase,
  storeId: string,
  cartId: string,
  giftCardId: string
): Promise<CartDTO> {
  const cart = await getCartForStore(db, storeId, cartId);
  assertStorefrontCart(cart);
  assertCartOpen(cart);

  const [collection] = await db
    .select({ id: paymentCollection.id })
    .from(paymentCollection)
    .where(
      and(
        eq(paymentCollection.storeId, storeId),
        eq(paymentCollection.cartId, cartId)
      )
    )
    .limit(1);
  if (!collection) {
    throw new CommerceError(
      "not_found",
      "Gift card is not applied to this cart"
    );
  }

  const rows = await db
    .select()
    .from(payment)
    .where(
      and(
        eq(payment.storeId, storeId),
        eq(payment.paymentCollectionId, collection.id),
        eq(payment.providerId, GIFT_CARD_PAYMENT_PROVIDER_ID)
      )
    )
    .orderBy(asc(payment.createdAt));
  const forCard = rows.filter(
    (row) => row.metadata?.giftCardId === giftCardId
  );
  const active = forCard.filter((row) => row.canceledAt === null);

  if (active.length === 0) {
    if (forCard.length > 0) {
      // Already removed: replay the request instead of failing or crediting
      // the balance twice.
      return cart;
    }
    throw new CommerceError(
      "not_found",
      "Gift card is not applied to this cart"
    );
  }

  const card = await getGiftCardRow(db, storeId, giftCardId);
  const total = active.reduce((sum, row) => sum + row.amount, 0);
  const now = new Date();
  const statements: BatchItem<"sqlite">[] = [];
  let balance = card.balance;

  for (const row of active) {
    const nextBalance = balance + row.amount;
    statements.push(
      db
        .update(payment)
        .set({ canceledAt: now })
        .where(
          and(
            eq(payment.id, row.id),
            eq(payment.storeId, storeId),
            isNull(payment.canceledAt)
          )
        ),
      db
        .update(giftCard)
        .set({
          balance: sql`${giftCard.balance} + ${row.amount}`,
          updatedAt: now,
        })
        .where(
          and(
            eq(giftCard.storeId, storeId),
            eq(giftCard.id, giftCardId),
            isNull(giftCard.deletedAt),
            sql`${giftCard.balance} = ${balance}`
          )
        ),
      db.insert(giftCardTransaction).values({
        id: newId(ID_PREFIX.giftCardTransaction),
        storeId,
        giftCardId,
        paymentId: row.id,
        type: "refund",
        amount: row.amount,
        balanceAfter: nextBalance,
        // One stable key per tender makes concurrent removals serialize: the
        // loser hits the unique index and its whole batch rolls back.
        idempotencyKey: `gift-card-remove:${row.id}`,
        metadata: { paymentCollectionId: collection.id },
      })
    );
    balance = nextBalance;
  }

  statements.push(
    db
      .update(paymentCollection)
      .set({
        authorizedAmount: sql`max(${paymentCollection.authorizedAmount} - ${total}, 0)`,
        capturedAmount: sql`max(${paymentCollection.capturedAmount} - ${total}, 0)`,
        completedAt: sql`CASE
          WHEN ${paymentCollection.capturedAmount} - ${total} >= ${paymentCollection.amount}
          THEN ${paymentCollection.completedAt}
          ELSE NULL
        END`,
        status: sql`CASE
          WHEN ${paymentCollection.capturedAmount} - ${total} >= ${paymentCollection.amount}
          THEN 'completed'
          WHEN ${paymentCollection.capturedAmount} - ${total} > 0
          THEN 'partially_captured'
          WHEN ${paymentCollection.authorizedAmount} - ${total} >= ${paymentCollection.amount}
          THEN 'authorized'
          WHEN ${paymentCollection.authorizedAmount} - ${total} > 0
          THEN 'partially_authorized'
          ELSE 'not_paid'
        END`,
      })
      .where(
        and(
          eq(paymentCollection.id, collection.id),
          eq(paymentCollection.storeId, storeId)
        )
      )
  );

  const [firstStatement, ...restStatements] = statements;
  try {
    await db.batch([firstStatement!, ...restStatements]);
  } catch (error) {
    if (isUniqueViolation(error)) {
      // A concurrent removal already credited the card.
      return await getCartForStore(db, storeId, cartId);
    }
    const constraint = giftCardConstraintError(error);
    if (constraint) {
      throw constraint;
    }
    throw error;
  }

  return await getCartForStore(db, storeId, cartId);
}

