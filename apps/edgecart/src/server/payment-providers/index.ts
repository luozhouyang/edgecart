import type { PaymentProvider } from "@edgecart/commerce";
import { createStripePaymentProvider } from "./stripe";

/**
 * Builds the adapter for a non-manual provider. Manual payments are handled
 * by the commerce service's local provider and never need an adapter here.
 */
export function resolvePaymentProvider(
    providerId: string,
    env: CloudflareEnv
): PaymentProvider | undefined {
    if (providerId === "stripe") {
        if (!env.STRIPE_SECRET_KEY) {
            return undefined;
        }
        return createStripePaymentProvider(
            env.STRIPE_SECRET_KEY,
            env.STRIPE_WEBHOOK_SECRET ?? null
        );
    }

    return undefined;
}
