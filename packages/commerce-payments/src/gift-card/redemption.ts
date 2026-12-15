import {
  CommerceError,
  ID_PREFIX,
  capture,
  cart as cartTable,
  errorMatchesConstraint,
  giftCard,
  giftCardTransaction,
  isUniqueViolation,
  newId,
  order,
  outboxEvent,
  payment,
  paymentCollection,
  paymentSession,
  refund,
} from "@edgecart/commerce-core";
import type {
  CommerceDatabase,
  GiftCardTransactionRow,
  PaymentCollectionRow,
} from "@edgecart/commerce-core";
import { getCartForStore } from "@edgecart/commerce-cart";
import type { CartDTO, Metadata } from "@edgecart/contract";
import type { BatchItem } from "drizzle-orm/batch";
import { and, asc, eq, isNull, inArray, ne, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import {
  getCollectionRow,
  getPaymentRow,
  orderPaymentStatusSql,
  resolveOrderId,
  getOrderTotalForPaymentStatus,
  stringValue,
} from "../payment/_shared";
import { createPaymentCollectionForStore } from "../payment/sessions";
import { assertPurchasedGiftCardsUnusedForOrder } from "./issuance";
import {
  assertGiftCardUsable,
  getGiftCardRow,
  hashGiftCardCode,
  normalizeGiftCardCode,
} from "./ledger";
import {
  buildGiftCardPurchaseUnusedGuardStatement,
  isGiftCardBalanceGuardError,
} from "./purchase-guard";

/**
 * Wallet-style tender recorded on the cart's payment collection. It is a
 * payment provider id for bookkeeping only and is deliberately absent from
 * `/store/payment-providers`: no session is ever created for it.
 */
export const GIFT_CARD_PAYMENT_PROVIDER_ID = "gift_card";

/** Internal idempotency namespace for removals; client keys may not use it. */
const INTERNAL_IDEMPOTENCY_PREFIX = "gift-card-remove:";

/** Maximum active gift-card tenders per cart. */
const MAX_GIFT_CARDS_PER_CART = 5;

/**
 * Refunded funds must be spendable: when a refund credits an already-expired
 * card, its expiry is moved to one year from the refund timestamp in the same
 * guarded update. Unexpired cards and cards without an expiry are unchanged.
 */
const REFUND_EXPIRY_EXTENSION_MS = 365 * 24 * 60 * 60 * 1000;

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

/**
 * Loads the live card for a presented code without asserting usability, so an
 * idempotent redemption replay can still succeed after the card is disabled
 * or expires. Callers assert usability for fresh redemptions.
 */
async function findGiftCardRowByCode(
  db: CommerceDatabase,
  storeId: string,
  code: string
) {
  const normalized = normalizeGiftCardCode(code);
  if (!normalized) {
    throw new CommerceError("invalid_data", "Gift card code is required");
  }
  const codeHash = await hashGiftCardCode(normalized, storeId);
  const [row] = await db
    .select()
    .from(giftCard)
    .where(
      and(
        eq(giftCard.storeId, storeId),
        eq(giftCard.codeHash, codeHash),
        isNull(giftCard.deletedAt)
      )
    )
    .limit(1);
  if (!row) {
    throw new CommerceError("not_found", "Gift card not found");
  }
  return row;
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

/**
 * A key may only ever replay the exact redemption it created. Any difference
 * in card, cart or requested amount is a caller error (409), not a replay.
 */
function assertRedemptionReplay(
  row: GiftCardTransactionRow,
  input: {
    giftCardId: string;
    cartId: string;
    requestedAmount: number | undefined;
  }
): void {
  const requested = input.requestedAmount ?? null;
  if (
    row.type !== "redeem" ||
    row.giftCardId !== input.giftCardId ||
    row.metadata?.cartId !== input.cartId ||
    row.metadata?.requestedAmount !== requested
  ) {
    throw new CommerceError(
      "conflict",
      "Idempotency key was already used for a different gift card operation"
    );
  }
}

/**
 * Redemption-specific error mapping. The guard sentinel writes a negative
 * `balance_after` only when the guarded write matched no row, so both ledger
 * trigger messages mean a concurrent state change, not an overdraft.
 */
function giftCardRedemptionError(error: unknown): CommerceError | null {
  if (errorMatchesConstraint(error, "gift_card_balance_mismatch")) {
    return new CommerceError(
      "conflict",
      "Gift card balance changed concurrently; retry the operation",
      "gift_card_conflict"
    );
  }
  if (errorMatchesConstraint(error, "gift_card_balance_negative")) {
    return new CommerceError(
      "conflict",
      "Gift card balance changed concurrently; retry the operation",
      "gift_card_conflict"
    );
  }
  if (errorMatchesConstraint(error, "payment_amount_exceeded")) {
    return new CommerceError(
      "conflict",
      "Payment collection cannot accept this gift card amount",
      "payment_amount_exceeded"
    );
  }
  return null;
}

async function hasActivePaymentSession(
  db: CommerceDatabase,
  storeId: string,
  collectionId: string
): Promise<boolean> {
  const [session] = await db
    .select({ id: paymentSession.id })
    .from(paymentSession)
    .where(
      and(
        eq(paymentSession.storeId, storeId),
        eq(paymentSession.paymentCollectionId, collectionId),
        inArray(paymentSession.status, [
          ...ACTIVE_PAYMENT_SESSION_STATUSES,
        ])
      )
    )
    .limit(1);
  return Boolean(session);
}

async function assertRedemptionCommitted(
  db: CommerceDatabase,
  storeId: string,
  paymentId: string,
  transactionId: string
): Promise<void> {
  const [paid] = await db
    .select({ id: payment.id })
    .from(payment)
    .where(and(eq(payment.storeId, storeId), eq(payment.id, paymentId)))
    .limit(1);
  const [ledger] = await db
    .select({ id: giftCardTransaction.id })
    .from(giftCardTransaction)
    .where(
      and(
        eq(giftCardTransaction.storeId, storeId),
        eq(giftCardTransaction.id, transactionId)
      )
    )
    .limit(1);
  if (!paid || !ledger) {
    throw new CommerceError(
      "conflict",
      "Gift card redemption was not applied; retry the operation",
      "gift_card_conflict"
    );
  }
}

function giftCardRefundError(error: unknown): CommerceError | null {
  if (
    errorMatchesConstraint(error, "gift_card_balance_mismatch") ||
    errorMatchesConstraint(error, "gift_card_balance_negative")
  ) {
    // A refund only credits the card, so both trigger messages mean the
    // guarded update missed (concurrent disable/delete/removal), not an
    // overdraft.
    return new CommerceError(
      "conflict",
      "Gift card balance changed concurrently; retry the operation",
      "gift_card_conflict"
    );
  }
  return null;
}

/**
 * Post-update card balance, evaluated by SQLite inside the same batch right
 * after the balance write. Using this instead of a value pre-read before the
 * batch keeps `balance_after` correct when another batch moved the balance in
 * between (the 0043 trigger compares it to the stored balance).
 */
function liveGiftCardBalance(storeId: string, giftCardId: string): SQL {
  return sql`(SELECT ${giftCard.balance} FROM ${giftCard} WHERE ${giftCard.id} = ${giftCardId} AND ${giftCard.storeId} = ${storeId})`;
}

/**
 * Sentinel written when the preceding guarded update matched no row. The
 * ledger trigger rejects a negative `balance_after`, aborting the whole batch
 * so no payment/refund/counter can commit without the balance movement.
 */
function guardedBalanceAfter(
  storeId: string,
  giftCardId: string
): SQL {
  return sql`CASE WHEN changes() = 1 THEN ${liveGiftCardBalance(storeId, giftCardId)} ELSE -1 END`;
}

/** In-batch predicate: the cart exists, is not deleted and is not completed. */
function cartIsOpenSql(storeId: string, cartId: string): SQL {
  return sql`exists (select 1 from ${cartTable} where ${cartTable.id} = ${cartId} and ${cartTable.storeId} = ${storeId} and ${cartTable.completedAt} is null and ${cartTable.deletedAt} is null)`;
}

/** In-batch predicate: the collection is not linked to an order yet. */
function collectionHasNoOrderSql(
  storeId: string,
  collectionId: string
): SQL {
  return sql`(select ${paymentCollection.orderId} from ${paymentCollection} where ${paymentCollection.id} = ${collectionId} and ${paymentCollection.storeId} = ${storeId}) is null`;
}

/**
 * In-batch predicate: the collection is linked to an order and, when it has a
 * cart, that cart completed checkout. Mirrors the pre-read refund guard so a
 * refund cannot commit against a cart-level or still-open collection.
 */
function collectionIsCompletedOrderSql(
  storeId: string,
  collectionId: string
): SQL {
  return sql`exists (
    select 1 from ${paymentCollection} pc
    join ${order} o on o.id = pc.order_id and o.store_id = pc.store_id
    join ${cartTable} c
      on c.id = coalesce(pc.cart_id, o.cart_id)
      and c.store_id = pc.store_id
    where pc.id = ${collectionId}
      and pc.store_id = ${storeId}
      and pc.order_id is not null
      and c.completed_at is not null
  )`;
}

async function assertRefundableOrderCollection(
  db: CommerceDatabase,
  storeId: string,
  collection: PaymentCollectionRow
): Promise<void> {
  if (!collection.orderId) {
    throw new CommerceError(
      "conflict",
      "Gift card refunds require a completed order",
      "gift_card_refund_requires_order"
    );
  }
  let cartId = collection.cartId;
  if (!cartId) {
    const [orderRow] = await db
      .select({ cartId: order.cartId })
      .from(order)
      .where(
        and(
          eq(order.storeId, storeId),
          eq(order.id, collection.orderId)
        )
      )
      .limit(1);
    if (!orderRow) {
      throw new CommerceError(
        "conflict",
        "Gift card refunds require a completed order",
        "gift_card_refund_requires_order"
      );
    }
    cartId = orderRow.cartId;
  }
  const [cartRow] = await db
    .select({ completedAt: cartTable.completedAt })
    .from(cartTable)
    .where(
      and(eq(cartTable.storeId, storeId), eq(cartTable.id, cartId))
    )
    .limit(1);
  if (!cartRow?.completedAt) {
    throw new CommerceError(
      "conflict",
      "Gift card refunds require a completed order",
      "gift_card_refund_requires_order"
    );
  }
}

/**
 * Applies a gift card to an open storefront cart.
 *
 * The card is charged immediately (payment + capture) and the collection's
 * authorized/captured counters move in the same D1 batch as the guarded
 * relative balance decrement and its ledger row. The ledger insert
 * immediately follows the decrement and forces a negative `balance_after`
 * unless `changes() = 1`, so a missed guard aborts the whole batch instead
 * of committing a payment without moving money. The guard also requires the
 * cart to still be open with an unlinked collection (checkout wins a race),
 * one active tender per card and at most five active tenders per cart.
 * Provider tenders are rejected (a card cannot be layered on
 * authorized/captured money) and the amount is capped by the collection's
 * effective remaining amount. `CartDTO.total` keeps its merchandise/shipping
 * meaning; callers subtract `giftCardTotal` for amount due.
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
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey?.startsWith(INTERNAL_IDEMPOTENCY_PREFIX)) {
    throw new CommerceError(
      "invalid_data",
      "Idempotency key uses a reserved gift card prefix"
    );
  }

  const card = await findGiftCardRowByCode(db, storeId, input.code);

  if (idempotencyKey) {
    const existing = await findTransactionByIdempotencyKey(
      db,
      storeId,
      idempotencyKey
    );
    if (existing) {
      assertRedemptionReplay(existing, {
        giftCardId: card.id,
        cartId,
        requestedAmount,
      });
      return await getCartForStore(db, storeId, cartId);
    }
  }

  // Only a fresh redemption checks usability; a replay above must keep
  // succeeding after the card was disabled or expired.
  assertGiftCardUsable(card);

  if (card.currencyCode !== cart.currencyCode) {
    throw new CommerceError("invalid_data", "Gift card currency mismatch");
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

  // A gift card is layered only on an empty collection. Provider money that
  // is already authorized or captured cannot be re-priced here, and adding a
  // tender on top would exceed the collection amount or overcharge the buyer.
  const [providerPayment] = await db
    .select({ id: payment.id })
    .from(payment)
    .where(
      and(
        eq(payment.storeId, storeId),
        eq(payment.paymentCollectionId, collection.id),
        ne(payment.providerId, GIFT_CARD_PAYMENT_PROVIDER_ID),
        isNull(payment.canceledAt)
      )
    )
    .limit(1);
  if (
    providerPayment ||
    collection.authorizedAmount > cart.giftCardTotal ||
    collection.capturedAmount > cart.giftCardTotal
  ) {
    throw new CommerceError(
      "conflict",
      "A provider payment already exists for this cart; clear it before applying a gift card",
      "payment_already_authorized"
    );
  }

  const activeGiftCardPayments = await db
    .select({ id: payment.id, metadata: payment.metadata })
    .from(payment)
    .where(
      and(
        eq(payment.storeId, storeId),
        eq(payment.paymentCollectionId, collection.id),
        eq(payment.providerId, GIFT_CARD_PAYMENT_PROVIDER_ID),
        isNull(payment.canceledAt)
      )
    );
  if (
    activeGiftCardPayments.some(
      (row) => row.metadata?.giftCardId === card.id
    )
  ) {
    throw new CommerceError(
      "conflict",
      "Gift card is already applied to this cart",
      "gift_card_already_applied"
    );
  }
  if (activeGiftCardPayments.length >= MAX_GIFT_CARDS_PER_CART) {
    throw new CommerceError(
      "conflict",
      `A cart can use at most ${MAX_GIFT_CARDS_PER_CART} gift cards`,
      "gift_card_limit"
    );
  }

  // v1 keeps provider sessions and gift cards mutually exclusive for a
  // checkout: a pending intent was minted for the full remaining amount and
  // would now overcharge. The storefront clears/rebuilds the session first.
  if (await hasActivePaymentSession(db, storeId, collection.id)) {
    throw new CommerceError(
      "conflict",
      "Clear the active payment session before applying a gift card",
      "active_payment_session"
    );
  }

  // Cap against the same effective total checkout enforces: the smaller of
  // the cart total and the collection amount, less everything already
  // authorized (gift cards only, after the guard above).
  const effectiveTotal = Math.min(cart.total, collection.amount);
  const remaining = effectiveTotal - collection.authorizedAmount;
  const amount = Math.min(
    requestedAmount ?? remaining,
    card.balance,
    remaining
  );
  if (amount <= 0) {
    throw new CommerceError(
      "invalid_data",
      remaining <= 0
        ? cart.giftCardTotal > cart.total
          ? "Applied gift cards exceed the cart total"
          : "Nothing left to apply"
        : "Gift card balance is insufficient"
    );
  }

  const paymentId = newId(ID_PREFIX.payment);
  const transactionId = newId(ID_PREFIX.giftCardTransaction);
  const now = new Date();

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
    // Relative debit: concurrent redemptions serialize instead of one
    // overwriting the other's balance. The guard rejects an overdraft.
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
          sql`${giftCard.balance} >= ${amount}`,
          sql`(${giftCard.expiresAt} is null or ${giftCard.expiresAt} > ${now.getTime()})`,
          // Checkout completion in the same window aborts the redemption: the
          // cart must still be open and the collection not linked to an order.
          cartIsOpenSql(storeId, cartId),
          collectionHasNoOrderSql(storeId, collection.id),
          // Unused cards purchased by a canceled or fully refunded order are
          // not redeemable while reconciliation disables them. Consumed
          // purchased cards stay usable even after an external refund (the
          // provider already moved the money; reconcile skips spent cards).
          sql`not exists (
            select 1 from ${order} o
            join ${giftCard} purchased on purchased.id = ${card.id}
            where o.store_id = ${storeId}
              and o.id = purchased.order_id
              and (o.status = 'canceled' or o.payment_status = 'refunded')
              and purchased.deleted_at is null
              and purchased.balance = purchased.initial_amount
              and not exists (
                select 1 from ${giftCardTransaction} t
                where t.store_id = purchased.store_id
                  and t.gift_card_id = purchased.id
                  and t.type in ('redeem', 'adjust')
                  and t.amount != 0
              )
          )`,
          // Re-check per-cart limits in-batch so concurrent applies cannot
          // add the same card twice or exceed the tender count.
          sql`not exists (
            select 1 from ${payment}
            where ${payment.storeId} = ${storeId}
              and ${payment.paymentCollectionId} = ${collection.id}
              and ${payment.providerId} = ${GIFT_CARD_PAYMENT_PROVIDER_ID}
              and ${payment.canceledAt} is null
              and ${payment.id} != ${paymentId}
              and json_extract(${payment.metadata}, '$.giftCardId') = ${card.id}
          )`,
          sql`(select count(*) from ${payment}
            where ${payment.storeId} = ${storeId}
              and ${payment.paymentCollectionId} = ${collection.id}
              and ${payment.providerId} = ${GIFT_CARD_PAYMENT_PROVIDER_ID}
              and ${payment.canceledAt} is null
              and ${payment.id} != ${paymentId}) < ${MAX_GIFT_CARDS_PER_CART}`
        )
      ),
    // Must stay immediately after the balance update: `changes()` is its
    // result. A missed guard writes a negative sentinel, which the ledger
    // trigger rejects, aborting the whole batch instead of committing a
    // payment without the balance movement.
    db.insert(giftCardTransaction).values({
      id: transactionId,
      storeId,
      giftCardId: card.id,
      paymentId,
      type: "redeem",
      amount: -amount,
      balanceAfter: guardedBalanceAfter(storeId, card.id),
      idempotencyKey,
      metadata: {
        cartId,
        paymentCollectionId: collection.id,
        requestedAmount: requestedAmount ?? null,
      },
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
        // Pre-order collections must stay reopenable: finalizing them here
        // locks the cart after a line/shipping change. Checkout derives the
        // order payment status from the counters, not this flag.
        status: "partially_captured",
        completedAt: null,
      })
      .where(
        and(
          eq(paymentCollection.id, collection.id),
          eq(paymentCollection.storeId, storeId)
        )
      ),
    db.insert(outboxEvent).values({
      id: newId(ID_PREFIX.outboxEvent),
      storeId,
      eventType: "gift_card.redeemed",
      aggregateType: "gift_card",
      aggregateId: card.id,
      payload: {
        gift_card_id: card.id,
        cart_id: cartId,
        payment_collection_id: collection.id,
        payment_id: paymentId,
        amount,
        currency_code: cart.currencyCode,
        requested_amount: requestedAmount ?? null,
        code_last4: card.codeLast4,
      },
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
        assertRedemptionReplay(existing, {
          giftCardId: card.id,
          cartId,
          requestedAmount,
        });
        return await getCartForStore(db, storeId, cartId);
      }
    }
    const constraint = giftCardRedemptionError(error);
    if (constraint) {
      throw constraint;
    }
    throw error;
  }

  await assertRedemptionCommitted(db, storeId, paymentId, transactionId);

  return await getCartForStore(db, storeId, cartId);
}

/**
 * Removes every active gift-card tender for `giftCardId` from the cart.
 *
 * The unrefunded portion of each tender (`amount - succeeded refunds`) is
 * credited back to the card, while a full-refunded tender is only canceled
 * (its refund already restored the balance, so removal credits nothing).
 * The payment cancel, guarded relative credit, `refund` ledger row, and
 * collection counters (including `refunded_amount` for the canceled tender)
 * move in one D1 batch. The cancel is guarded on the observed succeeded-refund
 * total so a refund committing after the pre-read aborts the batch; the
 * operation then retries from fresh reads and nets against the new refund. A
 * refund committing after the removal batch sees the canceled tender and
 * aborts instead, so no amount can be credited twice. A pending provider
 * session is rejected (the amount due would change under it); repeating the
 * call is a no-op.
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

  // Removal increases the amount due; a pending intent minted for the old
  // remaining amount would undercharge, so require it to be cleared first.
  if (await hasActivePaymentSession(db, storeId, collection.id)) {
    throw new CommerceError(
      "conflict",
      "Clear the active payment session before removing a gift card",
      "active_payment_session"
    );
  }

  await getGiftCardRow(db, storeId, giftCardId);

  const loadTenders = async () => {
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
      (entry) => entry.metadata?.giftCardId === giftCardId
    );
    return {
      forCard,
      active: forCard.filter((entry) => entry.canceledAt === null),
    };
  };

  const REMOVAL_ATTEMPTS = 3;
  for (let attempt = 0; attempt < REMOVAL_ATTEMPTS; attempt += 1) {
    const { forCard, active } = await loadTenders();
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

    const activePaymentIds = active.map((row) => row.id);
    const succeededRefunds = await db
      .select({ paymentId: refund.paymentId, amount: refund.amount })
      .from(refund)
      .where(
        and(
          eq(refund.storeId, storeId),
          inArray(refund.paymentId, activePaymentIds),
          eq(refund.status, "succeeded")
        )
      );
    const refundedByPayment = new Map<string, number>();
    for (const entry of succeededRefunds) {
      refundedByPayment.set(
        entry.paymentId,
        (refundedByPayment.get(entry.paymentId) ?? 0) + entry.amount
      );
    }

    let totalGross = 0;
    let totalRefunded = 0;
    let totalNet = 0;
    const plans = active.map((row) => {
      const refunded = refundedByPayment.get(row.id) ?? 0;
      const net = row.amount - refunded;
      if (net < 0) {
        throw new CommerceError(
          "conflict",
          "Gift card refunds exceed the tender amount",
          "gift_card_conflict"
        );
      }
      totalGross += row.amount;
      totalRefunded += refunded;
      totalNet += net;
      return { row, refunded, net };
    });

    const now = new Date();
    const statements: BatchItem<"sqlite">[] = [];
    const transactionIds: string[] = [];

    for (const { row, refunded, net } of plans) {
      statements.push(
        db
          .update(payment)
          .set({ canceledAt: now })
          .where(
            and(
              eq(payment.id, row.id),
              eq(payment.storeId, storeId),
              isNull(payment.canceledAt),
              // Checkout completion after the pre-read aborts the removal: the
              // cart must still be open and the collection not linked to an
              // order.
              cartIsOpenSql(storeId, cartId),
              collectionHasNoOrderSql(storeId, collection.id),
              // A refund that lands after the pre-read changes the observed
              // refunded total; abort so this removal retries with the new net.
              sql`(select coalesce(sum(${refund.amount}), 0) from ${refund}
                where ${refund.storeId} = ${storeId}
                  and ${refund.paymentId} = ${payment.id}
                  and ${refund.status} = 'succeeded') = ${refunded}`
            )
          )
      );

      if (net > 0) {
        const transactionId = newId(ID_PREFIX.giftCardTransaction);
        transactionIds.push(transactionId);
        statements.push(
          // Relative credit of only the unrefunded portion, gated on the
          // cancel above actually applying: `changes()` still refers to the
          // payment update. A concurrent removal that already canceled the
          // tender matches zero rows here and the ledger sentinel aborts the
          // batch instead of crediting twice.
          db
            .update(giftCard)
            .set({
              balance: sql`${giftCard.balance} + ${net}`,
              updatedAt: now,
            })
            .where(
              and(
                eq(giftCard.storeId, storeId),
                eq(giftCard.id, giftCardId),
                isNull(giftCard.deletedAt),
                sql`changes() = 1`
              )
            ),
          // Must stay immediately after the credit: `changes()` is its result
          // and the live subquery supplies the post-credit balance.
          db.insert(giftCardTransaction).values({
            id: transactionId,
            storeId,
            giftCardId,
            paymentId: row.id,
            type: "refund",
            amount: net,
            balanceAfter: guardedBalanceAfter(storeId, giftCardId),
            // One stable key per tender makes concurrent removals serialize:
            // the loser hits the unique index and its whole batch rolls back.
            idempotencyKey: `${INTERNAL_IDEMPOTENCY_PREFIX}${row.id}`,
            metadata: {
              paymentCollectionId: collection.id,
              grossAmount: row.amount,
              refundedAmount: refunded,
            },
          })
        );
      } else {
        // Fully refunded tender: no credit. This conditional insert writes a
        // negative `balance_after` sentinel only when the preceding cancel
        // matched no row, so the ledger trigger aborts the whole batch.
        statements.push(
          db.insert(giftCardTransaction).select(sql`
            SELECT
              ${newId(ID_PREFIX.giftCardTransaction)},
              ${storeId},
              ${giftCardId},
              ${null},
              ${row.id},
              'refund',
              0,
              -1,
              ${null},
              ${null},
              (unixepoch() * 1000)
            WHERE changes() = 0
          `)
        );
      }
    }

    statements.push(
      db
        .update(paymentCollection)
        .set({
          authorizedAmount: sql`max(${paymentCollection.authorizedAmount} - ${totalGross}, 0)`,
          capturedAmount: sql`max(${paymentCollection.capturedAmount} - ${totalGross}, 0)`,
          refundedAmount: sql`max(${paymentCollection.refundedAmount} - ${totalRefunded}, 0)`,
          completedAt: sql`CASE
            WHEN ${paymentCollection.capturedAmount} - ${totalGross} >= ${paymentCollection.amount}
            THEN ${paymentCollection.completedAt}
            ELSE NULL
          END`,
          status: sql`CASE
            WHEN ${paymentCollection.capturedAmount} - ${totalGross} >= ${paymentCollection.amount}
            THEN 'completed'
            WHEN ${paymentCollection.capturedAmount} - ${totalGross} > 0
            THEN 'partially_captured'
            WHEN ${paymentCollection.authorizedAmount} - ${totalGross} >= ${paymentCollection.amount}
            THEN 'authorized'
            WHEN ${paymentCollection.authorizedAmount} - ${totalGross} > 0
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

    if (totalNet > 0) {
      statements.push(
        db.insert(outboxEvent).values({
          id: newId(ID_PREFIX.outboxEvent),
          storeId,
          eventType: "gift_card.refunded",
          aggregateType: "gift_card",
          aggregateId: giftCardId,
          payload: {
            gift_card_id: giftCardId,
            cart_id: cartId,
            payment_collection_id: collection.id,
            payment_ids: activePaymentIds,
            amount: totalNet,
            reason: "cart_removal",
          },
        })
      );
    }

    const [firstStatement, ...restStatements] = statements;
    try {
      await db.batch([firstStatement!, ...restStatements]);
    } catch (error) {
      if (isUniqueViolation(error)) {
        const remaining = await db
          .select({ id: payment.id })
          .from(payment)
          .where(
            and(
              eq(payment.storeId, storeId),
              inArray(payment.id, activePaymentIds),
              isNull(payment.canceledAt)
            )
          )
          .limit(1);
        if (remaining.length === 0) {
          return await getCartForStore(db, storeId, cartId);
        }
        if (attempt < REMOVAL_ATTEMPTS - 1) {
          continue;
        }
        throw new CommerceError(
          "conflict",
          "Gift card removal was not applied; retry the operation",
          "gift_card_conflict"
        );
      }
      const constraint = giftCardRedemptionError(error);
      if (constraint) {
        // Another removal may have canceled every tender after this request
        // read them; replay instead of surfacing a conflict. A concurrent
        // refund changes the net credit, so retry from fresh reads.
        const remaining = await db
          .select({ id: payment.id })
          .from(payment)
          .where(
            and(
              eq(payment.storeId, storeId),
              inArray(payment.id, activePaymentIds),
              isNull(payment.canceledAt)
            )
          )
          .limit(1);
        if (remaining.length === 0) {
          return await getCartForStore(db, storeId, cartId);
        }
        if (attempt < REMOVAL_ATTEMPTS - 1) {
          continue;
        }
        throw constraint;
      }
      throw error;
    }

    const settledPayments = await db
      .select({ id: payment.id, canceledAt: payment.canceledAt })
      .from(payment)
      .where(
        and(
          eq(payment.storeId, storeId),
          inArray(
            payment.id,
            active.map((row) => row.id)
          )
        )
      );
    const settledLedger = await db
      .select({ id: giftCardTransaction.id })
      .from(giftCardTransaction)
      .where(
        and(
          eq(giftCardTransaction.storeId, storeId),
          inArray(giftCardTransaction.id, transactionIds)
        )
      );
    const allCanceled = active.every((row) =>
      settledPayments.some(
        (settled) => settled.id === row.id && settled.canceledAt !== null
      )
    );
    if (
      !allCanceled ||
      (transactionIds.length > 0 &&
        settledLedger.length !== transactionIds.length)
    ) {
      throw new CommerceError(
        "conflict",
        "Gift card removal was not applied; retry the operation",
        "gift_card_conflict"
      );
    }

    return await getCartForStore(db, storeId, cartId);
  }

  throw new CommerceError(
    "conflict",
    "Gift card removal was not applied; retry the operation",
    "gift_card_conflict"
  );
}

export interface RefundGiftCardPaymentOptions {
  idempotencyKey?: string | null;
  metadata?: Metadata | null;
  /**
   * When true, the refund batch atomically aborts if any gift cards purchased
   * by the order were already redeemed/adjusted. Local admin full refunds set
   * this; provider-initiated refunds rely on reconciliation skipping consumed
   * cards instead.
   */
  guardPurchasedGiftCardsUnused?: boolean;
  /**
   * Extra statements appended to the same atomic D1 batch after the refund.
   * Return/claim/exchange refunds use it for their bookkeeping.
   */
  extraStatements?: (context: {
    refundId: string;
    amount: number;
    nextRefunded: number;
    orderId: string | null;
    collection: PaymentCollectionRow;
  }) => BatchItem<"sqlite">[];
}

export interface RefundGiftCardPaymentResult {
  id: string;
  amount: number;
}

/**
 * Refunds a captured gift-card payment back onto the card that paid for it.
 *
 * The refund row, the guarded balance credit and its ledger entry, the
 * collection counter, the order payment status and the outbox event all move
 * in one D1 batch, so a card can never be credited without the payment being
 * marked refunded (or the reverse). The credit is relative and its
 * `balance_after` is read live inside the batch, so two concurrent
 * equal-amount refunds both land instead of one silently overwriting the
 * other. A refund never rewrites a canceled tender: removing a card from a
 * cart already restored its balance. Refunds require a completed order: a
 * cart-level tender on an open cart is rejected because crediting the card
 * would create spendable value while the tender stays applied.
 *
 * Expired cards are deliberately credited: a refund must return money to its
 * source. If the card is already expired when the refund commits, the same
 * guarded update extends `expires_at` to one year after the refund so the
 * returned balance is immediately redeemable; the extension is also recorded
 * as an `extend_expiry` ledger row. Disabled cards are rejected because their
 * balance is intentionally frozen.
 */
export async function refundGiftCardPayment(
  db: CommerceDatabase,
  storeId: string,
  paymentId: string,
  amount: number,
  options: RefundGiftCardPaymentOptions = {}
): Promise<RefundGiftCardPaymentResult> {
  const paymentRow = await getPaymentRow(db, storeId, paymentId);
  if (paymentRow.providerId !== GIFT_CARD_PAYMENT_PROVIDER_ID) {
    throw new CommerceError(
      "invalid_data",
      "Payment is not a gift card payment"
    );
  }

  const idempotencyKey = options.idempotencyKey?.trim() || null;
  if (idempotencyKey) {
    const [existing] = await db
      .select()
      .from(refund)
      .where(
        and(
          eq(refund.storeId, storeId),
          eq(refund.paymentId, paymentId),
          eq(refund.idempotencyKey, idempotencyKey)
        )
      )
      .limit(1);
    if (existing) {
      if (existing.status !== "succeeded") {
        throw new CommerceError(
          "conflict",
          `Refund did not succeed (status: ${existing.status})`
        );
      }
      if (existing.amount !== amount) {
        throw new CommerceError(
          "conflict",
          "Idempotency key was already used for a different refund amount",
          "refund_amount_mismatch"
        );
      }
      return { id: existing.id, amount: existing.amount };
    }
  }

  if (paymentRow.canceledAt) {
    // Canceled gift-card tenders were already credited back (for example by
    // removing the card from the cart); refunding them would double-credit.
    throw new CommerceError("conflict", "Payment is canceled");
  }

  const cardId = paymentRow.metadata
    ? stringValue(paymentRow.metadata.giftCardId)
    : null;
  if (!cardId) {
    throw new CommerceError(
      "invalid_data",
      "Payment has no gift card reference"
    );
  }

  // Cart-level gift-card refunds would create spendable card value while
  // the tender remains applied to the open cart. Only completed orders may
  // be refunded.
  const collection = await getCollectionRow(
    db,
    storeId,
    paymentRow.paymentCollectionId
  );
  await assertRefundableOrderCollection(db, storeId, collection);

  const [captureRows, refundRows] = await Promise.all([
    db.select().from(capture).where(eq(capture.paymentId, paymentId)),
    db.select().from(refund).where(eq(refund.paymentId, paymentId)),
  ]);
  const captured = captureRows.reduce((sum, row) => sum + row.amount, 0);
  const refunded = refundRows
    .filter((row) => row.status === "succeeded")
    .reduce((sum, row) => sum + row.amount, 0);
  const refundable = captured - refunded;

  if (refundable <= 0) {
    throw new CommerceError("conflict", "Payment has no refundable amount");
  }
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new CommerceError(
      "invalid_data",
      "Refund amount must be a positive integer"
    );
  }
  if (amount > refundable) {
    throw new CommerceError(
      "invalid_data",
      `amount must be between 1 and ${refundable}`
    );
  }

  const card = await getGiftCardRow(db, storeId, cardId);
  if (card.status !== "active") {
    throw new CommerceError(
      "invalid_data",
      "Enable the gift card before refunding"
    );
  }
  if (card.currencyCode !== paymentRow.currencyCode) {
    throw new CommerceError("invalid_data", "Gift card currency mismatch");
  }

  const orderId = await resolveOrderId(db, storeId, collection);
  const orderTotal = await getOrderTotalForPaymentStatus(
    db,
    storeId,
    orderId
  );
  const guardPurchaseCards =
    options.guardPurchasedGiftCardsUnused === true ||
    (amount === refundable && collection.orderId !== null);
  const refundId = newId(ID_PREFIX.refund);
  // Pre-read total handed to extraStatements bookkeeping. The outbox event
  // below reads the collection's live refunded_amount in the same batch, so
  // concurrent refunds report the committed running total.
  const nextRefunded = refunded + amount;
  const now = new Date();
  const nowMs = now.getTime();
  const extendedExpiresAt = new Date(nowMs + REFUND_EXPIRY_EXTENSION_MS);

  const statements: BatchItem<"sqlite">[] = [
    db.insert(refund).values({
      id: refundId,
      storeId,
      paymentId,
      amount,
      // The local refund id is also the reference: there is no external
      // provider confirmation to wait for.
      reference: refundId,
      idempotencyKey,
      status: "succeeded",
      metadata: {
        ...(options.metadata ?? {}),
        provider: GIFT_CARD_PAYMENT_PROVIDER_ID,
      },
    }),
    // Conditional expiry-extension ledger row. It is written only when the
    // card is expired at batch time; if the card guard below later misses,
    // the refund ledger sentinel aborts the whole batch too.
    db.insert(giftCardTransaction).select(sql`
      SELECT
        ${newId(ID_PREFIX.giftCardTransaction)},
        ${storeId},
        ${cardId},
        ${null},
        ${paymentId},
        'extend_expiry',
        0,
        ${liveGiftCardBalance(storeId, cardId)},
        ${`gift-card-refund-expiry:${refundId}`},
        ${JSON.stringify({
          source: "refund",
          previousExpiresAt: card.expiresAt
            ? card.expiresAt.toISOString()
            : null,
          expiresAt: extendedExpiresAt.toISOString(),
        })},
        (unixepoch() * 1000)
      WHERE EXISTS (
        SELECT 1 FROM ${giftCard}
        WHERE ${giftCard.storeId} = ${storeId}
          AND ${giftCard.id} = ${cardId}
          AND ${giftCard.status} = 'active'
          AND ${giftCard.deletedAt} IS NULL
          AND ${giftCard.expiresAt} IS NOT NULL
          AND ${giftCard.expiresAt} <= ${nowMs}
      )
    `),
    // Relative credit: concurrent refunds serialize and both land. The
    // ledger row below is gated on this update via `changes()`. Expired
    // cards get a deterministic one-year extension in the same update.
    db
      .update(giftCard)
      .set({
        balance: sql`${giftCard.balance} + ${amount}`,
        expiresAt: sql`CASE
          WHEN ${giftCard.expiresAt} IS NOT NULL AND ${giftCard.expiresAt} <= ${nowMs}
          THEN ${extendedExpiresAt.getTime()}
          ELSE ${giftCard.expiresAt}
        END`,
        updatedAt: now,
      })
      .where(
        and(
          eq(giftCard.storeId, storeId),
          eq(giftCard.id, cardId),
          eq(giftCard.status, "active"),
          isNull(giftCard.deletedAt),
          // A concurrent removal cancels the payment first; this guard then
          // matches zero rows and the ledger sentinel aborts the refund.
          sql`(select ${payment.canceledAt} from ${payment} where ${payment.id} = ${paymentId} and ${payment.storeId} = ${storeId}) is null`,
          // Defense in depth: the collection must still belong to a
          // completed order when the batch commits.
          collectionIsCompletedOrderSql(storeId, collection.id)
        )
      ),
    // Must stay immediately after the credit: `changes()` is its result and
    // the live subquery supplies the post-credit balance. A missed guard
    // writes a negative sentinel and the ledger trigger aborts the batch.
    db.insert(giftCardTransaction).values({
      id: newId(ID_PREFIX.giftCardTransaction),
      storeId,
      giftCardId: cardId,
      paymentId,
      type: "refund",
      amount,
      balanceAfter: guardedBalanceAfter(storeId, cardId),
      // Stable per refund so a retried batch cannot write the ledger twice
      // while keeping the caller's key free for card-level replay.
      idempotencyKey: `gift-card-refund:${refundId}`,
      metadata: { paymentCollectionId: collection.id },
    }),
    db
      .update(paymentCollection)
      .set({
        refundedAmount: sql`${paymentCollection.refundedAmount} + ${amount}`,
      })
      .where(
        and(
          eq(paymentCollection.id, collection.id),
          eq(paymentCollection.storeId, storeId)
        )
      ),
  ];

  if (guardPurchaseCards && orderId) {
    statements.push(
      buildGiftCardPurchaseUnusedGuardStatement(db, storeId, orderId)
    );
  }

  // Live outbox payload: total_refunded reads the collection after the
  // counter update in the same batch, so concurrent refunds each report the
  // committed total rather than their stale pre-read.
  statements.push(
    db.insert(outboxEvent).select(sql`
      SELECT
        ${newId(ID_PREFIX.outboxEvent)},
        ${storeId},
        ${"payment.refunded"},
        ${"payment"},
        ${paymentId},
        json_object(
          'payment_id', ${paymentId},
          'payment_collection_id', ${collection.id},
          'order_id', ${orderId},
          'amount', ${amount},
          'total_refunded', (
            SELECT ${paymentCollection.refundedAmount}
            FROM ${paymentCollection}
            WHERE ${paymentCollection.id} = ${collection.id}
          )
        ),
        'pending',
        0,
        ${now.getTime()},
        NULL,
        NULL,
        NULL,
        ${now.getTime()},
        ${now.getTime()}
      FROM ${payment}
      WHERE ${payment.id} = ${paymentId}
    `)
  );

  statements.push(
    db.insert(outboxEvent).select(sql`
      SELECT
        ${newId(ID_PREFIX.outboxEvent)},
        ${storeId},
        ${"gift_card.refunded"},
        ${"gift_card"},
        ${cardId},
        json_object(
          'gift_card_id', ${cardId},
          'payment_id', ${paymentId},
          'payment_collection_id', ${collection.id},
          'order_id', ${orderId},
          'amount', ${amount},
          'refund_id', ${refundId},
          'reason', 'payment_refund',
          'balance_after', (
            SELECT ${giftCard.balance}
            FROM ${giftCard}
            WHERE ${giftCard.id} = ${cardId}
              AND ${giftCard.storeId} = ${storeId}
          )
        ),
        'pending',
        0,
        ${nowMs},
        NULL,
        NULL,
        NULL,
        ${nowMs},
        ${nowMs}
      FROM ${giftCard}
      WHERE ${giftCard.storeId} = ${storeId} AND ${giftCard.id} = ${cardId}
    `)
  );

  if (orderId) {
    statements.push(
      db
        .update(order)
        .set({
          paymentStatus: orderPaymentStatusSql(collection.id, orderTotal),
        })
        .where(and(eq(order.id, orderId), eq(order.storeId, storeId)))
    );
  }

  if (options.extraStatements) {
    statements.push(
      ...options.extraStatements({
        refundId,
        amount,
        nextRefunded,
        orderId,
        collection,
      })
    );
  }

  try {
    const [firstStatement, ...restStatements] = statements;
    if (firstStatement) {
      await db.batch([firstStatement, ...restStatements]);
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      // A concurrent request with the same key won; its batch (including the
      // balance credit and bookkeeping) is the committed one.
      const [replayed] = await db
        .select()
        .from(refund)
        .where(
          and(
            eq(refund.storeId, storeId),
            eq(refund.paymentId, paymentId),
            idempotencyKey
              ? eq(refund.idempotencyKey, idempotencyKey)
              : eq(refund.reference, refundId)
          )
        )
        .limit(1);
      if (replayed) {
        if (replayed.status !== "succeeded") {
          throw new CommerceError(
            "conflict",
            `Refund did not succeed (status: ${replayed.status})`
          );
        }
        if (replayed.amount !== amount) {
          throw new CommerceError(
            "conflict",
            "Idempotency key was already used for a different refund amount",
            "refund_amount_mismatch"
          );
        }
        return { id: replayed.id, amount: replayed.amount };
      }
    }
    if (
      guardPurchaseCards &&
      orderId &&
      isGiftCardBalanceGuardError(error)
    ) {
      let guardError: unknown = null;
      try {
        await assertPurchasedGiftCardsUnusedForOrder(db, storeId, orderId);
      } catch (consumedError) {
        guardError = consumedError;
      }
      if (guardError) {
        throw guardError;
      }
    }
    const constraint = giftCardRefundError(error);
    if (constraint) {
      throw constraint;
    }
    if (errorMatchesConstraint(error, "payment_amount_exceeded")) {
      throw new CommerceError(
        "invalid_data",
        "Refund exceeds captured amount"
      );
    }
    throw error;
  }

  return { id: refundId, amount };
}
