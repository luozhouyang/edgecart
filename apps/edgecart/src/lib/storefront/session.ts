/**
 * Guest cart persistence and guest order access tokens.
 *
 * The cart id is not a secret per se, but it is the only thing binding a
 * browser to its cart, so it lives in sessionStorage (cleared when the tab
 * closes) rather than localStorage. Guest order tokens are bearer secrets for
 * order reads and stay in sessionStorage for the same reason.
 */

const CART_KEY_PREFIX = "edgecart:storefront:cart:";
const ORDER_TOKEN_PREFIX = "edgecart:storefront:order-token:";
const CHECKOUT_IDEMPOTENCY_PREFIX = "edgecart:storefront:checkout-key:";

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

export function getStoredCartId(storeHandle: string): string | null {
  return storage()?.getItem(`${CART_KEY_PREFIX}${storeHandle}`) ?? null;
}

export function storeCartId(storeHandle: string, cartId: string): void {
  storage()?.setItem(`${CART_KEY_PREFIX}${storeHandle}`, cartId);
}

export function clearStoredCartId(storeHandle: string): void {
  storage()?.removeItem(`${CART_KEY_PREFIX}${storeHandle}`);
}

export function getOrderToken(orderId: string): string | null {
  return storage()?.getItem(`${ORDER_TOKEN_PREFIX}${orderId}`) ?? null;
}

/**
 * Guest order links in transactional email carry the token in the URL
 * fragment (`#token=...`). A fragment never reaches the server, the access
 * logs, or a `Referer` header, unlike a query string.
 */
export function readOrderTokenFromHash(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  const hash = window.location.hash;
  if (!hash.startsWith("#token=")) {
    return null;
  }
  const value = decodeURIComponent(hash.slice("#token=".length));
  return value.length > 0 ? value : null;
}

/** Replaces the URL with the same page minus the token fragment. */
export function clearOrderTokenHash(): void {
  if (typeof window === "undefined") {
    return;
  }
  if (!window.location.hash.startsWith("#token=")) {
    return;
  }
  window.history.replaceState(
    null,
    "",
    window.location.pathname + window.location.search
  );
}

export function storeOrderToken(orderId: string, token: string): void {
  storage()?.setItem(`${ORDER_TOKEN_PREFIX}${orderId}`, token);
}

export function clearOrderToken(orderId: string): void {
  storage()?.removeItem(`${ORDER_TOKEN_PREFIX}${orderId}`);
}

/**
 * A checkout key that is stable across retries of the same cart state: a
 * double-clicked "Place order" or a retried request replays the original
 * response instead of creating a second order. The key is rotated whenever
 * the cart id changes and once checkout succeeds.
 */
export function getCheckoutIdempotencyKey(cartId: string): string {
  const store = storage();
  const name = `${CHECKOUT_IDEMPOTENCY_PREFIX}${cartId}`;
  const existing = store?.getItem(name);
  if (existing) {
    return existing;
  }
  const key =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  store?.setItem(name, key);
  return key;
}

export function clearCheckoutIdempotencyKey(cartId: string): void {
  storage()?.removeItem(`${CHECKOUT_IDEMPOTENCY_PREFIX}${cartId}`);
}
