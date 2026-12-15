import { getDb } from "@/server/db";
import { readJsonWithSchema, readJsonWithIdempotencyWithSchema } from "@/server/http";
import { capturePaymentSchema, createPaymentCollectionSchema, createPaymentSessionSchema, manualPaymentSchema, refundPaymentSchema, webhookPayloadSchema } from "@edgecart/api-schemas";
import { resolvePaymentProvider } from "@/server/payment-providers";
import { requirePublishableKey } from "@/server/middlewares/publishable-key";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { assertPurchasedGiftCardsUnusedForOrder, authorizePaymentSessionForStore, capturePaymentForStore, CommerceError, createPaymentCollectionForStore, createPaymentSessionForStore, entityResponse, getPaymentCollectionForStore, getPaymentForStore, handlePaymentWebhookEvent, isGiftCardOrderMissingError, issueGiftCardsForOrder, listPaymentCollectionsForStore, listPaymentsForStore, listResponse, parseGiftCardPreviousKeys, parseListParams, reconcileGiftCardsForOrder, recordManualPaymentForStore, recordPaymentWebhookEvent, refundPaymentForStore } from "@edgecart/commerce";
import type { CreatePaymentCollectionRequest, CreatePaymentSessionRequest, AmountRequest, CapturePaymentRequest, Metadata, RefundPaymentRequest, WebhookPayload } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

/**
 * Admins can see session state but must not receive provider client secrets,
 * which are bearer tokens for confirming a payment.
 */
function redactCollectionSecrets<T extends { sessions: { data: Metadata }[] }>(
    collection: T
): T {
    return {
        ...collection,
        sessions: collection.sessions.map((session) => {
            const { client_secret: _clientSecret, ...data } = session.data;
            return { ...session, data };
        }),
    };
}

function providerOptions(c: {
    env: Env;
}) {
    return {
        resolveProvider: (providerId: string) =>
            resolvePaymentProvider(providerId, c.env),
    };
}

function encryptionOptions(c: { env: Env }) {
    return {
        encryptionKey: c.env.GIFT_CARD_ENCRYPTION_KEY || undefined,
        previousEncryptionKeys: parseGiftCardPreviousKeys(
            c.env.GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
        ),
    };
}


router.post(
    "/store/payment-collections",
    requirePublishableKey,
    async (c) => {
        const body = await readJsonWithSchema(c, createPaymentCollectionSchema);
        const collection = await createPaymentCollectionForStore(
            c.get("db"),
            c.get("storeId")!,
            body,
            providerOptions(c)
        );
        return c.json(
            entityResponse("paymentCollection", collection),
            201
        );
    }
);

router.get(
    "/store/payment-collections/:id",
    requirePublishableKey,
    async (c) => {
        const collection = await getPaymentCollectionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("paymentCollection", collection));
    }
);

router.post(
    "/store/payment-collections/:id/sessions",
    requirePublishableKey,
    async (c) => {
        const body = await readJsonWithSchema(c, createPaymentSessionSchema);
        const collection = await createPaymentSessionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body,
            providerOptions(c)
        );
        return c.json(entityResponse("paymentCollection", collection), 201);
    }
);

/**
 * Storefront payment configuration. The Stripe publishable key is safe to
 * expose (it identifies the account, it cannot move money); the secret key is
 * never read here. A client initializes Stripe.js with the publishable key
 * and confirms the PaymentIntent with the session's `client_secret`.
 */
router.get(
    "/store/payment-providers",
    requirePublishableKey,
    async (c) => {
        const providers: { id: string }[] = [{ id: "manual" }];
        const stripeConfigured = Boolean(c.env.STRIPE_SECRET_KEY);
        if (stripeConfigured) {
            providers.push({ id: "stripe" });
        }
        return c.json({
            paymentProviders: providers,
            publishableKey: stripeConfigured
                ? c.env.STRIPE_PUBLISHABLE_KEY ?? null
                : null,
        });
    }
);

router.post(
    "/store/payment-sessions/:id/authorize",
    requirePublishableKey,
    async (c) => {
        const collection = await authorizePaymentSessionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            providerOptions(c)
        );
        return c.json(entityResponse("paymentCollection", collection));
    }
);

router.get(
    "/payment-collections",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listPaymentCollectionsForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                status: c.req.query("status") || undefined,
                orderId: c.req.query("orderId") || undefined,
                cartId: c.req.query("cartId") || undefined,
            }
        );

        return c.json(
            listResponse(
                "paymentCollections",
                result.paymentCollections.map(redactCollectionSecrets),
                result.count,
                params
            )
        );
    }
);

router.get(
    "/payment-collections/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const collection = await getPaymentCollectionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(
            entityResponse(
                "paymentCollection",
                redactCollectionSecrets(collection)
            )
        );
    }
);

router.get(
    "/payments",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listPaymentsForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                paymentCollectionId:
                    c.req.query("paymentCollectionId") || undefined,
            }
        );

        return c.json(
            listResponse("payments", result.payments, result.count, params)
        );
    }
);

router.get(
    "/payments/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const payment = await getPaymentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("payment", payment));
    }
);

router.post(
    "/payments/:id/capture",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithIdempotencyWithSchema(c, capturePaymentSchema);
        const collection = await capturePaymentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body,
            providerOptions(c)
        );
        // The collection DTO carries the order link, so the app layer can
        // issue without making commerce-payments import commerce-orders for
        // this direction. A partial capture issues nothing.
        if (collection.orderId) {
            try {
                await issueGiftCardsForOrder(
                    c.get("db"),
                    c.get("storeId")!,
                    collection.orderId,
                    encryptionOptions(c)
                );
            } catch (error) {
                if (isGiftCardOrderMissingError(error)) {
                    console.error(
                        `[gift-cards] skipping issuance for deleted order ${collection.orderId} after capture`
                    );
                } else {
                    throw error;
                }
            }
        }
        return c.json(
            entityResponse("paymentCollection", collection)
        );
    }
);

/**
 * Records an offline (cash, transfer, ...) payment against an order. The
 * admin supplies the exact amount; the platform never guesses it. Replaying
 * the same idempotency key returns the original payment instead of charging
 * twice.
 */
router.post(
    "/orders/:id/payments/manual",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithIdempotencyWithSchema(
            c,
            manualPaymentSchema
        );
        const result = await recordManualPaymentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body,
            {
                giftCardEncryptionKey: c.env.GIFT_CARD_ENCRYPTION_KEY,
                giftCardPreviousEncryptionKeys: parseGiftCardPreviousKeys(
                    c.env.GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
                ),
            }
        );
        return c.json(result, 201);
    }
);

router.post(
    "/payments/:id/refund",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const db = c.get("db");
        const storeId = c.get("storeId")!;
        const paymentId = c.req.param("id");
        const body = await readJsonWithIdempotencyWithSchema(c, refundPaymentSchema);
        const payment = await getPaymentForStore(db, storeId, paymentId);
        const currentCollection = await getPaymentCollectionForStore(
            db,
            storeId,
            payment.paymentCollectionId
        );
        const captured = payment.captures.reduce(
            (sum, row) => sum + row.amount,
            0
        );
        const refunded = payment.refunds
            .filter((row) => row.status === "succeeded")
            .reduce((sum, row) => sum + row.amount, 0);
        const refundable = captured - refunded;
        const existingReplay = Boolean(
            body.idempotencyKey &&
                payment.refunds.some(
                    (row) => row.idempotencyKey === body.idempotencyKey
                )
        );
        const isFullRefund =
            body.amount === undefined || body.amount === refundable;
        if (
            !existingReplay &&
            currentCollection.orderId &&
            refundable > 0 &&
            isFullRefund
        ) {
            await assertPurchasedGiftCardsUnusedForOrder(
                db,
                storeId,
                currentCollection.orderId
            );
        }
        const collection = await refundPaymentForStore(
            db,
            storeId,
            paymentId,
            body,
            {
                ...providerOptions(c),
                // Local refund batches re-check consumption atomically at
                // commit time; external provider refunds already moved money
                // and rely on reconciliation skipping consumed cards.
                guardPurchasedGiftCardsUnused:
                    !existingReplay &&
                    currentCollection.orderId !== null &&
                    refundable > 0 &&
                    isFullRefund,
            }
        );
        // Reconcile after the refund commits: a full refund disables the
        // cards purchased by this order; a partial refund leaves them active.
        if (collection.orderId) {
            await reconcileGiftCardsForOrder(
                db,
                storeId,
                collection.orderId,
                encryptionOptions(c)
            );
        }
        return c.json(
            entityResponse("paymentCollection", collection)
        );
    }
);

router.post("/payments/webhooks/:provider", async (c) => {
    c.set("db", getDb());
    const providerId = c.req.param("provider");

    if (providerId === "stripe") {
        const provider = resolvePaymentProvider("stripe", c.env);
        if (!provider?.verifyWebhook) {
            throw new CommerceError(
                "not_allowed",
                "Stripe webhook is not configured"
            );
        }

        // Signature verification must see the exact bytes Stripe sent.
        const rawBody = await c.req.text();
        const event = await provider.verifyWebhook({
            rawBody,
            headers: c.req.raw.headers,
        });
        const result = await handlePaymentWebhookEvent(
            c.get("db"),
            "stripe",
            event,
            {
                giftCardEncryptionKey: c.env.GIFT_CARD_ENCRYPTION_KEY,
                giftCardPreviousEncryptionKeys: parseGiftCardPreviousKeys(
                    c.env.GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
                ),
            }
        );
        return c.json(
            {
                received: true,
                duplicate: result.duplicate,
                event: result.event,
            },
            202
        );
    }

    const expected = c.env.PAYMENT_WEBHOOK_SECRET;
    if (!expected) {
        throw new CommerceError(
            "not_allowed",
            "PAYMENT_WEBHOOK_SECRET is not configured"
        );
    }

    const provided = c.req.header("x-webhook-secret");
    if (!provided || provided !== expected) {
        throw new CommerceError("unauthorized", "Invalid webhook secret");
    }

    const payload = await readJsonWithSchema(c, webhookPayloadSchema);
    const eventId =
        typeof payload.id === "string" && payload.id
            ? payload.id
            : undefined;

    if (!eventId) {
        throw new CommerceError(
            "invalid_data",
            "Webhook payload must include a string id"
        );
    }

    const result = await recordPaymentWebhookEvent(
        c.get("db"),
        c.req.param("provider"),
        eventId,
        typeof payload.type === "string" ? payload.type : undefined,
        payload
    );

    return c.json(
        {
            received: true,
            duplicate: result.duplicate,
            event: result.event,
        },
        202
    );
});

export { router };
