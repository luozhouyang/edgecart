import { loadStripe, type Stripe } from "@stripe/stripe-js";

/**
 * Stripe.js is expensive to load and must only run in the browser. Cache the
 * instance per publishable key so navigation between checkout states does not
 * re-download it.
 */
let cached: { key: string; promise: Promise<Stripe | null> } | null = null;

export function getStripe(publishableKey: string): Promise<Stripe | null> {
  if (typeof window === "undefined") {
    return Promise.resolve(null);
  }
  if (!cached || cached.key !== publishableKey) {
    cached = { key: publishableKey, promise: loadStripe(publishableKey) };
  }
  return cached.promise;
}

export function isStripeKey(publishableKey: string): boolean {
  return /^pk_(test|live)_/.test(publishableKey);
}
