import type { CartDTO, PaymentCollectionDTO } from "@edgecart/commerce";

/**
 * Checkout progress that must survive a redirect-based payment method.
 *
 * Card payments confirm without leaving the page, but wallets and bank
 * redirects send the browser to the provider and back. Stripe then appends
 * `payment_intent` and `payment_intent_client_secret` to the return URL, and
 * the checkout page needs the local ids to authorize and complete the order.
 */
export interface StoredCheckoutState {
  collectionId: string;
  sessionId: string;
  clientSecret: string;
  cartId: string;
}

const CHECKOUT_STATE_PREFIX = "edgecart:storefront:checkout-state:";

function storage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function getCheckoutState(cartId: string): StoredCheckoutState | null {
  const raw = storage()?.getItem(`${CHECKOUT_STATE_PREFIX}${cartId}`);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredCheckoutState;
    if (
      typeof parsed.collectionId === "string" &&
      typeof parsed.sessionId === "string" &&
      typeof parsed.clientSecret === "string" &&
      typeof parsed.cartId === "string"
    ) {
      return parsed;
    }
  } catch {
    // Corrupt state is discarded below.
  }
  storage()?.removeItem(`${CHECKOUT_STATE_PREFIX}${cartId}`);
  return null;
}

export function storeCheckoutState(state: StoredCheckoutState): void {
  storage()?.setItem(
    `${CHECKOUT_STATE_PREFIX}${state.cartId}`,
    JSON.stringify(state)
  );
}

export function clearCheckoutState(cartId: string): void {
  storage()?.removeItem(`${CHECKOUT_STATE_PREFIX}${cartId}`);
}

export function cartNeedsShipping(cart: CartDTO | null): boolean {
  return Boolean(cart?.items.some((item) => item.requires_shipping));
}

export function collectionFullyAuthorized(
  collection: PaymentCollectionDTO,
  total: number
): boolean {
  return total <= 0 || collection.authorized_amount >= total;
}
