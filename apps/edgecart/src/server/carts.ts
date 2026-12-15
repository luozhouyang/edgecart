import { readJsonWithSchema } from "@/server/http";
import { addLineItemSchema, applyPromotionSchema, createCartSchema, redeemGiftCardSchema, shippingMethodSchema, updateCartSchema, updateLineItemSchema } from "@edgecart/api-schemas";
import {
    resolveCustomer,
    resolveOrCreateCustomer,
} from "@/server/middlewares/customer";
import { requirePublishableKey } from "@/server/middlewares/publishable-key";
import { enforceGiftCardAttemptLimit, releaseGiftCardAttempt } from "@/server/middlewares/ratelimit";
import { resolvePaymentProvider } from "@/server/payment-providers";
import {
    applyPluginCartHooks,
    validateMerchantCheckout,
    validatePluginCheckout,
} from "@/server/plugin-hooks";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { CommerceError, addCartShippingMethod, addLineItemToCart, applyCartPromotion, applyGiftCardToCart, canDecryptGiftCardCiphertextAsync, cancelActivePaymentSessions, claimGuestOrderForStore, completeCartForStore, createCartForStore, createPaymentCollectionForStore, deleteCartLineItem, deleteCartShippingMethod, deletedResponse, entityResponse, errorBody, getCartForStore, getOrderForBuyer, giftCard as giftCardTable, isGiftCardOrderMissingError, issueGiftCardsForOrder, listGiftCardsForOrder, parseGiftCardPreviousKeys, removeCartPromotion, removeGiftCardFromCart, revealGiftCardCodeForStore, setCartCustomer, updateCartForStore, updateCartLineItem } from "@edgecart/commerce";
import type { CartDTO } from "@edgecart/contract";
import { env } from "cloudflare:workers";
import { and, eq, inArray } from "drizzle-orm";
import type { Context } from "hono";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

/** Applies the merchant + plugin pricing overlay to every cart response. */
async function cartResponse(
    c: Context<HonoRuntimeContext>,
    cart: CartDTO,
    status: 200 | 201 = 200
) {
    const customerId = c.get("customerId");
    const apiKeyId = c.get("apiKeyId");
    let adjusted: CartDTO;
    try {
        adjusted = await applyPluginCartHooks(c.env, {
            db: c.get("db"),
            storeId: c.get("storeId")!,
            requestId: c.get("requestId"),
            actor: customerId
                ? { type: "customer", id: customerId }
                : { type: "system", ...(apiKeyId ? { id: apiKeyId } : {}) },
            cart,
        });
    } catch (error) {
        // A cart mutation has already committed by the time we build the
        // response. Returning an error would invite the client to retry (and
        // possibly double-apply a line change), so mutations return the
        // committed cart unadjusted with a warning header. Reads still fail
        // closed per the cart:calculate contract.
        if (c.req.method === "GET") {
            throw error;
        }
        console.error("Plugin cart overlay failed after a mutation", error);
        c.header("x-plugin-pricing-unavailable", "1");
        return c.json(entityResponse("cart", cart), status);
    }
    return c.json(entityResponse("cart", adjusted), status);
}

/**
 * Loads a cart for a storefront route. Draft-order and order-edit carts are
 * admin-only; they answer with the same not_found as a missing cart so a
 * storefront caller cannot discover (or mutate) them by id.
 */
async function getPublicCart(
    c: Context<HonoRuntimeContext>,
    cartId: string
): Promise<CartDTO> {
    const cart = await getCartForStore(
        c.get("db"),
        c.get("storeId")!,
        cartId
    );
    if (
        cart.metadata.draftOrder === true ||
        cart.metadata.orderEdit === true
    ) {
        throw new CommerceError("not_found", "Cart not found");
    }
    return cart;
}

router.use("/store/carts/*", requirePublishableKey);
router.use("/store/carts", requirePublishableKey);
router.use("/store/gift-cards/*", requirePublishableKey);
router.use("/store/orders/*", requirePublishableKey);

router.post("/store/gift-cards/redeem", async (c) => {
    const body = await readJsonWithSchema(c, redeemGiftCardSchema);
    // Verify store ownership before consuming any limiter budget. Unknown or
    // cross-store cart ids must not be able to create limiter rows.
    const ownedCart = await getPublicCart(c, body.cartId);
    const attempt = await enforceGiftCardAttemptLimit(c, ownedCart.id);
    if (!attempt.allowed) {
        console.warn("Gift card attempt rate limited", {
            cartId: ownedCart.id,
            storeId: c.get("storeId"),
            ipHash: attempt.ipHash,
            blockedBy: attempt.blockedBy,
        });
        return c.json(
            errorBody(
                "not_allowed",
                "Too many gift card attempts. Please wait and try again.",
                "rate_limit_exceeded"
            ),
            429
        );
    }
    try {
        const cart = await applyGiftCardToCart(
            c.get("db"),
            c.get("storeId")!,
            ownedCart.id,
            {
                code: body.code,
                amount: body.amount,
                idempotencyKey: body.idempotencyKey,
            }
        );
        // A success must not consume the failure budget.
        await releaseGiftCardAttempt(attempt);
        return cartResponse(c, cart);
    } catch (error) {
        // The claimed slots stay consumed: this was a failed attempt.
        // Diagnostics only: never log the submitted code or its last four.
        console.warn("Gift card redemption failed", {
            cartId: ownedCart.id,
            storeId: c.get("storeId"),
            ipHash: attempt.ipHash,
            errorType: (error as { type?: string } | null)?.type ?? null,
            failureCode: (error as { code?: string } | null)?.code ?? null,
        });
        throw error;
    }
});

/**
 * Storefront recovery for the v1 rule that provider sessions and gift-card
 * tenders cannot coexist. Voids every active provider intent for the cart's
 * collection so the buyer can re-apply a gift card; checkout then rebuilds a
 * session for the new remaining amount.
 */
router.post(
    "/store/carts/:id/gift-cards/clear-payment-sessions",
    async (c) => {
        const cart = await getPublicCart(c, c.req.param("id"));
        if (cart.total <= 0) {
            return c.json({ canceledSessions: 0 });
        }
        const providerOptions = {
            resolveProvider: (providerId: string) =>
                resolvePaymentProvider(providerId, c.env),
        };
        const collection = await createPaymentCollectionForStore(
            c.get("db"),
            c.get("storeId")!,
            { cartId: cart.id },
            providerOptions
        );
        const canceledSessions = await cancelActivePaymentSessions(
            c.get("db"),
            c.get("storeId")!,
            collection,
            providerOptions
        );
        return c.json({ canceledSessions });
    }
);

router.post("/store/carts", resolveOrCreateCustomer, async (c) => {
    const body = await readJsonWithSchema(c, createCartSchema);
    const customerId = c.get("customerId");
    // A signed-in buyer's cart is linked at creation so checkout copies the
    // customer onto the order. The session decides the identity.
    const input = customerId ? { ...body, customerId } : body;
    const cart = await createCartForStore(
        c.get("db"),
        c.get("storeId")!,
        c.get("salesChannelIds")!,
        input
    );
    return cartResponse(c, cart, 201);
});

router.get("/store/carts/:id", async (c) => {
    const cart = await getPublicCart(c, c.req.param("id"));
    return cartResponse(c, cart);
});

router.post("/store/carts/:id", async (c) => {
    await getPublicCart(c, c.req.param("id"));
    const body = await readJsonWithSchema(c, updateCartSchema);
    const cart = await updateCartForStore(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        body
    );
    return cartResponse(c, cart);
});

router.post("/store/carts/:id/line-items", async (c) => {
    await getPublicCart(c, c.req.param("id"));
    const body = await readJsonWithSchema(c, addLineItemSchema);
    const cart = await addLineItemToCart(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        body,
        { salesChannelIds: c.get("salesChannelIds") ?? [] }
    );
    return cartResponse(c, cart, 201);
});

router.post("/store/carts/:id/line-items/:lineId", async (c) => {
    await getPublicCart(c, c.req.param("id"));
    const body = await readJsonWithSchema(c, updateLineItemSchema);
    const cart = await updateCartLineItem(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        c.req.param("lineId"),
        body
    );
    return cartResponse(c, cart);
});

router.delete("/store/carts/:id/line-items/:lineId", async (c) => {
    await getPublicCart(c, c.req.param("id"));
    const id = await deleteCartLineItem(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        c.req.param("lineId")
    );
    return c.json(deletedResponse(id, "line_item"));
});

router.post("/store/carts/:id/shipping-methods", async (c) => {
    await getPublicCart(c, c.req.param("id"));
    const body = await readJsonWithSchema(c, shippingMethodSchema);
    const cart = await addCartShippingMethod(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        body
    );
    return cartResponse(c, cart, 201);
});

router.delete(
    "/store/carts/:id/shipping-methods/:methodId",
    async (c) => {
        await getPublicCart(c, c.req.param("id"));
        const id = await deleteCartShippingMethod(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("methodId")
        );
        return c.json(deletedResponse(id, "shipping_method"));
    }
);

router.post("/store/carts/:id/promotions", async (c) => {
    await getPublicCart(c, c.req.param("id"));
    const body = await readJsonWithSchema(c, applyPromotionSchema);
    const cart = await applyCartPromotion(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        body
    );
    return cartResponse(c, cart, 201);
});

router.delete("/store/carts/:id/promotions/:promotionId", async (c) => {
    await getPublicCart(c, c.req.param("id"));
    const cart = await removeCartPromotion(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        c.req.param("promotionId")
    );
    return cartResponse(c, cart);
});

router.delete("/store/carts/:id/gift-cards/:giftCardId", async (c) => {
    await getPublicCart(c, c.req.param("id"));
    const cart = await removeGiftCardFromCart(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        c.req.param("giftCardId")
    );
    return cartResponse(c, cart);
});

router.post(
    "/store/carts/:id/customer",
    resolveCustomer,
    async (c) => {
        await getPublicCart(c, c.req.param("id"));
        const customerId = c.get("customerId");
        if (!customerId) {
            throw new CommerceError(
                "unauthorized",
                "Sign in to associate a customer with the cart"
            );
        }

        // The buyer identity comes from the session, never from the body.
        const cart = await setCartCustomer(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            { customerId }
        );
        return cartResponse(c, cart);
    }
);

router.post("/store/carts/:id/complete", resolveOrCreateCustomer, async (c) => {
    const cart = await getPublicCart(c, c.req.param("id"));
    const storeId = c.get("storeId")!;
    // Fail before the order/payment commit when the deployment cannot store
    // a revealable code for a gift-card product line.
    if (
        cart.items.some((item) => item.isGiftcard) &&
        !(c.env ?? env).GIFT_CARD_ENCRYPTION_KEY
    ) {
        throw new CommerceError(
            "unexpected_state",
            "GIFT_CARD_ENCRYPTION_KEY is required to sell gift cards",
            "gift_card_encryption_required"
        );
    }
    const actor = (() => {
        const customerId = c.get("customerId");
        if (customerId) {
            return { type: "customer" as const, id: customerId };
        }
        const apiKeyId = c.get("apiKeyId");
        return {
            type: "system" as const,
            ...(apiKeyId ? { id: apiKeyId } : {}),
        };
    })();
    const order = await completeCartForStore(
        c.get("db"),
        storeId,
        c.req.param("id"),
        {
            idempotencyKey: c.req.header("Idempotency-Key"),
            requestPath: c.req.path,
            requestMethod: "POST",
            actorId: c.get("apiKeyId"),
            prepareCart: async (cart) => {
                let prepared = cart;
                const customerId = c.get("customerId");
                // Carts started as a guest (or before sign-in) are claimed by
                // the signed-in buyer at completion. Never move a cart that
                // already belongs to another customer. This hook runs under the
                // checkout claim, so the cart is already closed.
                if (customerId && !prepared.customerId) {
                    prepared = await setCartCustomer(
                        c.get("db"),
                        storeId,
                        prepared.id,
                        { customerId },
                        { allowClosedUnderClaim: true }
                    );
                }
                return applyPluginCartHooks(c.env, {
                    db: c.get("db"),
                    storeId,
                    requestId: c.get("requestId"),
                    actor,
                    cart: prepared,
                });
            },
            validateCheckout: async ({ cart }) => {
                // Merchant policy runs before plugin policy and both are
                // fail-closed; a block stops the checkout before any write.
                await validateMerchantCheckout(c.get("db"), {
                    storeId,
                    cart,
                });
                await validatePluginCheckout(c.env, {
                    storeId,
                    requestId: c.get("requestId"),
                    actor,
                    cart,
                });
            },
            // A cart that is already fully paid at completion (for example,
            // entirely covered by gift cards) issues its purchased cards here.
            // The callback is retry-safe: checkout replays the committed order
            // and issuance skips units that already have a card.
            afterCompletion: async (completed) => {
                try {
                    await issueGiftCardsForOrder(
                        c.get("db"),
                        storeId,
                        completed.id,
                        {
                            encryptionKey:
                                (c.env ?? env).GIFT_CARD_ENCRYPTION_KEY ||
                                undefined,
                            previousEncryptionKeys:
                                parseGiftCardPreviousKeys(
                                    (c.env ?? env)
                                        .GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
                                ),
                        }
                    );
                } catch (error) {
                    if (isGiftCardOrderMissingError(error)) {
                        // The order can be deleted after completion commits
                        // but before issuance runs. Skip issuance rather than
                        // fail a checkout that already succeeded.
                        console.error(
                            "[gift-cards] skipping issuance for deleted order after checkout",
                            { storeId, orderId: completed.id }
                        );
                    } else {
                        throw error;
                    }
                }
            },
            resolveProvider: (providerId: string) =>
                resolvePaymentProvider(providerId, c.env),
        }
    );
    return c.json(entityResponse("order", order));
});

router.post("/store/orders/:id/claim", resolveCustomer, async (c) => {
    const customerId = c.get("customerId");
    if (!customerId) {
        throw new CommerceError(
            "unauthorized",
            "Sign in to claim this order"
        );
    }

    const order = await claimGuestOrderForStore(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        customerId
    );
    return c.json(entityResponse("order", order));
});

function buyerAccess(c: Context<HonoRuntimeContext>) {
    return {
        customerId: c.get("customerId") ?? null,
        guestToken: c.req.header("x-guest-token") ?? null,
    };
}

/**
 * Cards purchased by an order, visible only to the signed-in owner or the
 * holder of the order's guest token. Codes are not included; the buyer must
 * reveal each card explicitly so every reveal is audited.
 */
router.get("/store/orders/:id/gift-cards", resolveCustomer, async (c) => {
    const storeId = c.get("storeId")!;
    const order = await getOrderForBuyer(
        c.get("db"),
        storeId,
        c.req.param("id"),
        buyerAccess(c)
    );
    const cards = await listGiftCardsForOrder(
        c.get("db"),
        storeId,
        order.id
    );
    const runtimeEnv = c.env ?? env;
    const encryptionKey = runtimeEnv.GIFT_CARD_ENCRYPTION_KEY || undefined;
    const previousEncryptionKeys = parseGiftCardPreviousKeys(
        runtimeEnv.GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
    );
    // One extra query instead of loading every card's transaction ledger just
    // to know whether its encrypted code is present.
    const ciphertextRows =
        cards.length > 0
            ? await c
                  .get("db")
                  .select({
                      id: giftCardTable.id,
                      codeCiphertext: giftCardTable.codeCiphertext,
                  })
                  .from(giftCardTable)
                  .where(
                      and(
                          eq(giftCardTable.storeId, storeId),
                          inArray(
                              giftCardTable.id,
                              cards.map((card) => card.id)
                          )
                      )
                  )
            : [];
    const revealableIds = new Set(
        (
            await Promise.all(
                ciphertextRows.map(async (row) => ({
                    id: row.id,
                    revealable: await canDecryptGiftCardCiphertextAsync(
                        row.codeCiphertext,
                        encryptionKey,
                        previousEncryptionKeys
                    ),
                }))
            )
        )
            .filter((row) => row.revealable)
            .map((row) => row.id)
    );
    const giftCards = cards.map((card) => ({
        ...card,
        revealAvailable: revealableIds.has(card.id),
    }));
    c.header("Cache-Control", "no-store");
    return c.json({ giftCards });
});

router.post(
    "/store/orders/:id/gift-cards/:giftCardId/reveal",
    resolveCustomer,
    async (c) => {
        const storeId = c.get("storeId")!;
        const order = await getOrderForBuyer(
            c.get("db"),
            storeId,
            c.req.param("id"),
            buyerAccess(c)
        );
        const cards = await listGiftCardsForOrder(
            c.get("db"),
            storeId,
            order.id
        );
        const giftCardId = c.req.param("giftCardId");
        if (!cards.some((card) => card.id === giftCardId)) {
            throw new CommerceError("not_found", "Gift card not found");
        }
        c.header("Cache-Control", "no-store");
        return c.json(
            await revealGiftCardCodeForStore(
                c.get("db"),
                storeId,
                giftCardId,
                {
                    encryptionKey:
                        (c.env ?? env).GIFT_CARD_ENCRYPTION_KEY || undefined,
                    previousEncryptionKeys: parseGiftCardPreviousKeys(
                        (c.env ?? env).GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
                    ),
                    actorId: c.get("customerId") ?? null,
                }
            )
        );
    }
);

router.get("/store/orders/:id", resolveCustomer, async (c) => {
    const order = await getOrderForBuyer(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        buyerAccess(c)
    );
    return c.json(entityResponse("order", order));
});

export { router };
