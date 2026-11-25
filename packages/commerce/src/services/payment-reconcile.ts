import { and, eq, inArray, ne } from "drizzle-orm";
import { chunk } from "../common/chunks";
import { CommerceError } from "../common/errors";
import type { CommerceDatabase } from "../db";
import type { PaymentCollectionRow } from "../dto/payment";
import {
  paymentSession,
  type PaymentSessionStatus,
} from "../schema/payment";
import type { PaymentProviderOptions } from "./payment-provider";

const ACTIVE_SESSION_STATUSES: PaymentSessionStatus[] = [
  "pending",
  "requires_more",
  "pending_authorization",
];

/**
 * Cancels provider sessions that no longer match the collection amount.
 *
 * Payment sessions are created for the amount outstanding at that moment. If
 * the cart total changes afterwards, an old intent would either overcharge
 * (cart shrank) or leave a gap (cart grew); both must be recreated by the
 * storefront. Provider cancellation happens before the local rows are marked
 * canceled so a failed provider call never hides a live authorization.
 */
export async function cancelActivePaymentSessionsForAmountChange(
  db: CommerceDatabase,
  storeId: string,
  collection: PaymentCollectionRow,
  nextAmount: number,
  options: PaymentProviderOptions = {}
): Promise<number> {
  if (nextAmount === collection.amount) {
    return 0;
  }

  const sessions = await db
    .select()
    .from(paymentSession)
    .where(
      and(
        eq(paymentSession.storeId, storeId),
        eq(paymentSession.paymentCollectionId, collection.id),
        inArray(paymentSession.status, ACTIVE_SESSION_STATUSES),
        ne(paymentSession.amount, nextAmount)
      )
    );

  if (sessions.length === 0) {
    return 0;
  }

  for (const session of sessions) {
    if (session.providerId === "manual") {
      continue;
    }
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
    });
  }

  const ids = sessions.map((session) => session.id);
  for (const part of chunk(ids)) {
    await db
      .update(paymentSession)
      .set({ status: "canceled" })
      .where(
        and(
          eq(paymentSession.storeId, storeId),
          inArray(paymentSession.id, part),
          inArray(paymentSession.status, ACTIVE_SESSION_STATUSES)
        )
      );
  }

  return sessions.length;
}
