import { and, eq, inArray, ne } from "drizzle-orm";
import { CommerceError } from "../common/errors";
import { appliedRowCount } from "../common/rows";
import type { CommerceDatabase } from "../db";
import type { PaymentCollectionRow } from "../dto/payment";
import { paymentSession } from "../schemas/payment";
import type { PaymentSessionStatus } from "@edgecart/contract";
import type { PaymentProviderOptions } from "./payment-provider";

/** Minimal collection shape needed to compare and cancel sessions. */
export type PaymentCollectionAmountRef = Pick<
  PaymentCollectionRow,
  "id" | "amount" | "authorizedAmount"
>;

const ACTIVE_SESSION_STATUSES: PaymentSessionStatus[] = [
  "pending",
  "requires_more",
  "pending_authorization",
];

/**
 * Cancels provider sessions that no longer match the collection amount.
 *
 * Payment sessions are created for the amount outstanding at that moment
 * (`collection.amount - authorized_amount`), so a stale intent must be
 * compared against the *new* outstanding amount, not the new collection
 * total. If the cart total changes afterwards, an old intent would either
 * overcharge (cart shrank) or leave a gap (cart grew); both must be recreated
 * by the storefront.
 *
 * Each session is marked canceled immediately after its provider
 * authorization is gone, so a later provider failure cannot leave an
 * already-dead intent in an active local state (which would block a
 * replacement through the active-session unique index).
 */
export async function cancelActivePaymentSessionsForAmountChange(
  db: CommerceDatabase,
  storeId: string,
  collection: PaymentCollectionAmountRef,
  nextAmount: number,
  options: PaymentProviderOptions = {}
): Promise<number> {
  const currentRemaining = Math.max(
    collection.amount - collection.authorizedAmount,
    0
  );
  const nextRemaining = Math.max(
    nextAmount - collection.authorizedAmount,
    0
  );
  if (nextRemaining === currentRemaining) {
    return 0;
  }

  return await cancelActivePaymentSessionsWhere(
    db,
    storeId,
    collection,
    options,
    nextRemaining
  );
}

/**
 * Cancels every active provider session for a collection regardless of its
 * amount. The storefront uses this before re-pricing a payment collection for
 * a gift-card tender: v1 keeps provider sessions and gift cards mutually
 * exclusive, so the old intent must be voided before the card can be applied.
 * Sessions that already moved on (authorized at the provider) are skipped by
 * the shared cancellation loop, exactly like an amount change.
 */
export async function cancelActivePaymentSessions(
  db: CommerceDatabase,
  storeId: string,
  collection: PaymentCollectionAmountRef,
  options: PaymentProviderOptions = {}
): Promise<number> {
  return await cancelActivePaymentSessionsWhere(
    db,
    storeId,
    collection,
    options
  );
}

async function cancelActivePaymentSessionsWhere(
  db: CommerceDatabase,
  storeId: string,
  collection: PaymentCollectionAmountRef,
  options: PaymentProviderOptions,
  keepAmount?: number
): Promise<number> {
  const amountFilter = keepAmount === undefined
    ? []
    : [ne(paymentSession.amount, keepAmount)];
  const sessions = await db
    .select()
    .from(paymentSession)
    .where(
      and(
        eq(paymentSession.storeId, storeId),
        eq(paymentSession.paymentCollectionId, collection.id),
        inArray(paymentSession.status, ACTIVE_SESSION_STATUSES),
        ...amountFilter
      )
    );

  if (sessions.length === 0) {
    return 0;
  }

  let canceled = 0;
  for (const session of sessions) {
    // Re-read the row: between the list query and this loop the webhook (or
    // the buyer's own authorize call) may have finalized a real
    // authorization. Voiding it at the provider would silently take money
    // back after the buyer already paid, so a session that moved on is left
    // alone and the caller sizes the collection against the new amount.
    const [current] = await db
      .select({
        status: paymentSession.status,
        data: paymentSession.data,
      })
      .from(paymentSession)
      .where(
        and(
          eq(paymentSession.storeId, storeId),
          eq(paymentSession.id, session.id)
        )
      )
      .limit(1);

    if (
      !current ||
      !ACTIVE_SESSION_STATUSES.includes(current.status) ||
      // A provider status of `requires_capture`/`succeeded` means the money
      // is (or is about to be) held; the webhook is authoritative and the
      // local row is simply stale.
      current.data?.authorized === true
    ) {
      continue;
    }

    if (session.providerId !== "manual") {
      const provider = options.resolveProvider?.(session.providerId);
      if (!provider) {
        throw new CommerceError(
          "invalid_data",
          `Payment provider is not configured: ${session.providerId}`
        );
      }
      if (!provider.cancelAuthorization) {
        throw new CommerceError(
          "invalid_data",
          `Payment provider cannot cancel authorizations: ${provider.id}`
        );
      }
      await provider.cancelAuthorization({
        storeId,
        collectionId: collection.id,
        paymentId: null,
        sessionId: session.id,
        data: session.data,
        // Session-scoped key stays stable if a retry happens after the
        // provider void succeeded but before the local status update ran.
        idempotencyKey: `payment-session-cancel:${storeId}:${collection.id}:${session.id}`,
        metadata: {
          reason: "payment_session_cancel",
          store_id: storeId,
          payment_collection_id: collection.id,
          payment_session_id: session.id,
        },
      });
    }

    const updated = await db
      .update(paymentSession)
      .set({ status: "canceled" })
      .where(
        and(
          eq(paymentSession.storeId, storeId),
          eq(paymentSession.id, session.id),
          inArray(paymentSession.status, ACTIVE_SESSION_STATUSES)
        )
      );
    // The CAS predicate decides whether a row was still active; D1 reports
    // the applied row count in `meta.changes`.
    if (appliedRowCount(updated) > 0) {
      canceled += 1;
    }
  }

  return canceled;
}
