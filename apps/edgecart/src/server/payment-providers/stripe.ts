import {
    CommerceError,
    type PaymentAuthorizationProviderContext,
    type PaymentAuthorizationProviderResult,
    type PaymentCaptureProviderContext,
    type PaymentProvider,
    type PaymentProviderOperationResult,
    type PaymentRefundProviderContext,
    type PaymentSessionProviderContext,
    type PaymentSessionProviderResult,
    type PaymentWebhookEvent,
    type PaymentWebhookVerificationInput,
} from "@edgecart/commerce";
import Stripe from "stripe";
import type { Metadata, MetadataValue, PaymentWebhookData } from "@edgecart/contract";

function stringValue(value: MetadataValue | null | undefined): string | null {
    return typeof value === "string" && value.length > 0 ? value : null;
}

function stripeResourceId(
    value: string | { id: string } | null | undefined
): string | null {
    if (typeof value === "string") {
        return value.length > 0 ? value : null;
    }
    return value ? value.id : null;
}

function intentIdFrom(data: Metadata | null): string {
    const intentId = stringValue(data?.payment_intent_id);
    if (!intentId) {
        throw new CommerceError(
            "conflict",
            "Payment session is missing the Stripe PaymentIntent id"
        );
    }
    return intentId;
}

function toStripeMetadata(
    metadata: Metadata | null | undefined
): Record<string, string> {
    const result: Record<string, string> = {};
    if (!metadata) {
        return result;
    }
    for (const [key, value] of Object.entries(metadata)) {
        if (
            typeof value === "string" ||
            typeof value === "number" ||
            typeof value === "boolean"
        ) {
            result[key] = String(value);
        }
    }
    return result;
}

function mapIntentStatus(
    status: Stripe.PaymentIntent.Status
): PaymentAuthorizationProviderResult["status"] {
    switch (status) {
        case "requires_capture":
            return "authorized";
        case "succeeded":
            return "captured";
        case "canceled":
            return "failed";
        default:
            return "requires_action";
    }
}

/**
 * Stripe adapter. It only performs provider calls; the commerce service owns
 * D1 writes, counters, and idempotent replay.
 *
 * Stripe amounts are already the smallest currency unit, which matches the
 * platform's integer minor units (including zero-decimal currencies such as
 * JPY and three-decimal currencies such as KWD).
 */
export function createStripePaymentProvider(
    secretKey: string,
    webhookSecret?: string | null
): PaymentProvider {
    const stripe = new Stripe(secretKey, {
        httpClient: Stripe.createFetchHttpClient(),
        maxNetworkRetries: 2,
        // A Worker request should not wait on a hung provider connection.
        timeout: 20_000,
        appInfo: { name: "edgecart", version: "1.0.0" },
    });
    const cryptoProvider = Stripe.createSubtleCryptoProvider();

    const provider: PaymentProvider = {
        id: "stripe",
        external: true,
        supportsMultipleCaptures: false,

        async createSession(
            context: PaymentSessionProviderContext
        ): Promise<PaymentSessionProviderResult> {
            const intent = await stripe.paymentIntents.create(
                {
                    amount: context.amount,
                    currency: context.currencyCode.toLowerCase(),
                    capture_method: "manual",
                    automatic_payment_methods: { enabled: true },
                    metadata: {
                        store_id: context.storeId,
                        payment_collection_id: context.collectionId,
                        payment_session_id: context.sessionId,
                    },
                },
                { idempotencyKey: `session:${context.sessionId}` }
            );

            return {
                data: {
                    provider: "stripe",
                    payment_intent_id: intent.id,
                    client_secret: intent.client_secret,
                    provider_status: intent.status,
                },
                status: "pending_authorization",
            };
        },

        async authorizeSession(
            context: PaymentAuthorizationProviderContext
        ): Promise<PaymentAuthorizationProviderResult> {
            const intent = await stripe.paymentIntents.retrieve(
                intentIdFrom(context.sessionData)
            );

            return {
                status: mapIntentStatus(intent.status),
                data: {
                    payment_intent_id: intent.id,
                    provider_status: intent.status,
                    amount_received: intent.amount_received,
                    latest_charge: stripeResourceId(intent.latest_charge),
                },
                captureReference: stripeResourceId(intent.latest_charge) ?? intent.id,
                capturedAmount:
                    intent.status === "succeeded"
                        ? intent.amount_received
                        : null,
            };
        },

        async capture(
            context: PaymentCaptureProviderContext
        ): Promise<PaymentProviderOperationResult> {
            const intent = await stripe.paymentIntents.capture(
                intentIdFrom(context.paymentData),
                { amount_to_capture: context.amount },
                { idempotencyKey: context.idempotencyKey }
            );
            const charge = stripeResourceId(intent.latest_charge);

            return {
                reference: charge ?? intent.id,
                data: {
                    payment_intent_id: intent.id,
                    provider_status: intent.status,
                    charge_id: charge,
                    amount_received: intent.amount_received,
                },
            };
        },

        async refund(
            context: PaymentRefundProviderContext
        ): Promise<PaymentProviderOperationResult> {
            const refund = await stripe.refunds.create(
                {
                    payment_intent: intentIdFrom(context.paymentData),
                    amount: context.amount,
                    metadata: {
                        ...toStripeMetadata(context.metadata),
                        store_id: context.storeId,
                        payment_id: context.paymentId,
                        refund_id: context.refundId,
                        idempotency_key: context.idempotencyKey,
                    },
                },
                { idempotencyKey: context.idempotencyKey }
            );

            return {
                reference: refund.id,
                data: {
                    provider: "stripe",
                    provider_status: refund.status,
                    refund_id: refund.id,
                    payment_intent_id: stripeResourceId(refund.payment_intent),
                },
            };
        },

        async cancelAuthorization(context) {
            const intentId = stringValue(context.data?.payment_intent_id);
            if (!intentId) {
                return;
            }

            try {
                const intent = await stripe.paymentIntents.retrieve(intentId);
                if (
                    intent.status === "requires_capture" ||
                    intent.status === "requires_confirmation" ||
                    intent.status === "requires_payment_method" ||
                    intent.status === "requires_action"
                ) {
                    await stripe.paymentIntents.cancel(
                        intentId,
                        {},
                        context.idempotencyKey
                            ? { idempotencyKey: context.idempotencyKey }
                            : undefined
                    );
                }
            } catch (error) {
                // A missing intent is already gone; anything else must surface
                // so order cancellation does not leave funds authorized.
                if (
                    error instanceof Stripe.errors.StripeInvalidRequestError &&
                    error.code === "resource_missing"
                ) {
                    return;
                }
                throw error;
            }
        },
    };

    if (webhookSecret) {
        provider.verifyWebhook = async (
            input: PaymentWebhookVerificationInput
        ): Promise<PaymentWebhookEvent> => {
            const signature = input.headers.get("stripe-signature");
            if (!signature) {
                throw new CommerceError(
                    "unauthorized",
                    "Missing Stripe-Signature header"
                );
            }

            let event: Stripe.Event;
            try {
                event = await stripe.webhooks.constructEventAsync(
                    input.rawBody,
                    signature,
                    webhookSecret,
                    undefined,
                    cryptoProvider
                );
            } catch (error) {
                console.error("Stripe webhook signature verification failed", error);
                throw new CommerceError(
                    "unauthorized",
                    "Invalid Stripe webhook signature"
                );
            }

            const data: PaymentWebhookData = JSON.parse(
                JSON.stringify(event.data)
            );
            const raw: Metadata = JSON.parse(JSON.stringify(event));

            return {
                id: event.id,
                type: event.type,
                data,
                raw,
            };
        };
    }

    return provider;
}
