/**
 * Pure helpers for storefront gift-card UI. Kept free of React and fetch so
 * the amount and error behaviour can be unit-tested in workerd.
 */

/** Amount still payable after gift-card tenders, never negative. */
export function giftCardAmountDue(
  total: number,
  giftCardTotal: number
): number {
  return Math.max(0, total - giftCardTotal);
}

/** Display label that never echoes the full code. */
export function giftCardLast4Label(last4: string): string {
  return `Gift card ending in ${last4}`;
}

interface ErrorShape {
  status?: unknown;
  code?: unknown;
  message?: unknown;
}

function errorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") {
    return null;
  }
  const { code } = error as ErrorShape;
  return typeof code === "string" ? code : null;
}

/**
 * A provider session or an already-authorized payment blocks gift-card
 * tenders. Clearing sessions can recover the first case; the second is
 * surfaced by the same control so the buyer gets one consistent action.
 */
export function isGiftCardRecoverableError(error: unknown): boolean {
  const code = errorCode(error);
  return (
    code === "active_payment_session" ||
    code === "payment_already_authorized"
  );
}

/**
 * Reveal-specific copy. A 404 here means the card is no longer on the order,
 * not that the buyer mistyped a redemption code, so it must not reuse the
 * "check the code" message.
 */
export function giftCardRevealErrorMessage(error: unknown): string {
  const code = errorCode(error);
  if (code === "gift_card_reveal_unavailable") {
    return "The full code cannot be shown because this store has not configured gift-card code encryption. Contact the store if you need the code.";
  }
  return "The full code is no longer available for this order. Refresh the page or contact the store.";
}

/**
 * Maps the API's stable error codes to buyer-facing copy. Returns null when
 * the error is not gift-card specific so callers can fall back to the generic
 * message (which already comes from the server).
 */
export function giftCardErrorMessage(error: unknown): string | null {
  if (!error || typeof error !== "object") {
    return null;
  }
  const { status, message } = error as ErrorShape;
  const normalizedCode = errorCode(error);
  const normalizedMessage = typeof message === "string" ? message : "";

  switch (normalizedCode) {
    case "rate_limit_exceeded":
      return "Too many gift card attempts. Please wait a few minutes and try again.";
    case "active_payment_session":
      return "A card payment is already in progress for this order. Finish or restart checkout before changing gift cards.";
    case "payment_already_authorized":
      return "This order already has an authorized payment, so a gift card can no longer be added.";
    case "gift_card_conflict":
      return "This gift card conflicts with the current cart. Refresh the cart and try again.";
    case "gift_card_reveal_unavailable":
      return "The full code cannot be shown because this store has not configured gift-card code encryption. Contact the store if you need the code.";
    default:
      break;
  }

  if (
    normalizedMessage.toLowerCase().includes("currency mismatch")
  ) {
    return "This gift card is in a different currency than the cart.";
  }
  if (
    normalizedMessage.toLowerCase().includes("applied gift cards exceed") ||
    normalizedMessage.toLowerCase().includes("nothing left to apply")
  ) {
    return "The cart's remaining amount is already fully covered by gift cards.";
  }
  if (status === 404) {
    return "That gift card code wasn't found. Check the code and try again.";
  }
  return null;
}
