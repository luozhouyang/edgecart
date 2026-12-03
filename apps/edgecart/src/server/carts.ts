import { readJson } from "@/server/http";
import {
    resolveCustomer,
    resolveOrCreateCustomer,
} from "@/server/middlewares/customer";
import { requirePublishableKey } from "@/server/middlewares/publishable-key";
import { resolvePaymentProvider } from "@/server/payment-providers";
import {
    applyPluginCartHooks,
    validateMerchantCheckout,
    validatePluginCheckout,
} from "@/server/plugin-hooks";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    CommerceError,
    addCartShippingMethod,
    addLineItemToCart,
    applyCartPromotion,
    claimGuestOrderForStore,
    completeCartForStore,
    createCartForStore,
    deleteCartLineItem,
    deleteCartShippingMethod,
    deletedResponse,
    entityResponse,
    getCartForStore,
    getOrderForBuyer,
    removeCartPromotion,
    setCartCustomer,
    updateCartForStore,
    updateCartLineItem,
    type AddLineItemRequest,
    type ApplyPromotionRequest,
    type CartCustomerRequest,
    type CartDTO,
    type CreateCartRequest,
    type ShippingMethodRequest,
    type UpdateCartRequest,
    type UpdateLineItemRequest,
} from "@edgecart/commerce";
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

router.use("/store/carts/*", requirePublishableKey);
router.use("/store/carts", requirePublishableKey);
router.use("/store/orders/*", requirePublishableKey);

router.post("/store/carts", resolveOrCreateCustomer, async (c) => {
    const body = await readJson<CreateCartRequest>(c);
    const customerId = c.get("customerId");
    // A signed-in buyer's cart is linked at creation so checkout copies the
    // customer onto the order. The session decides the identity.
    const input: CreateCartRequest = customerId
        ? { ...body, customer_id: customerId }
        : body;
    const cart = await createCartForStore(
        c.get("db"),
        c.get("storeId")!,
        c.get("salesChannelIds")!,
        input
    );
    return cartResponse(c, cart, 201);
});

router.get("/store/carts/:id", async (c) => {
    const cart = await getCartForStore(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id")
    );
    return cartResponse(c, cart);
});

router.post("/store/carts/:id", async (c) => {
    const body = await readJson<UpdateCartRequest>(c);
    const cart = await updateCartForStore(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        body
    );
    return cartResponse(c, cart);
});

router.post("/store/carts/:id/line-items", async (c) => {
    const body = await readJson<AddLineItemRequest>(c);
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
    const body = await readJson<UpdateLineItemRequest>(c);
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
    const id = await deleteCartLineItem(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        c.req.param("lineId")
    );
    return c.json(deletedResponse(id, "line_item"));
});

router.post("/store/carts/:id/shipping-methods", async (c) => {
    const body = await readJson<ShippingMethodRequest>(c);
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
    const body = await readJson<ApplyPromotionRequest>(c);
    const cart = await applyCartPromotion(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        body
    );
    return cartResponse(c, cart, 201);
});

router.delete("/store/carts/:id/promotions/:promotionId", async (c) => {
    const cart = await removeCartPromotion(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        c.req.param("promotionId")
    );
    return cartResponse(c, cart);
});

router.post(
    "/store/carts/:id/customer",
    resolveCustomer,
    async (c) => {
        const customerId = c.get("customerId");
        if (!customerId) {
            throw new CommerceError(
                "unauthorized",
                "Sign in to associate a customer with the cart"
            );
        }

        // The buyer identity comes from the session, never from the body.
        const customer: CartCustomerRequest = { customer_id: customerId };
        const cart = await setCartCustomer(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            customer
        );
        return cartResponse(c, cart);
    }
);

router.post("/store/carts/:id/complete", resolveOrCreateCustomer, async (c) => {
    const storeId = c.get("storeId")!;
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
                // already belongs to another customer.
                if (customerId && !prepared.customer_id) {
                    prepared = await setCartCustomer(
                        c.get("db"),
                        storeId,
                        prepared.id,
                        { customer_id: customerId }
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

router.get("/store/orders/:id", resolveCustomer, async (c) => {
    const order = await getOrderForBuyer(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        {
            customerId: c.get("customerId") ?? null,
            guestToken: c.req.header("x-guest-token") ?? null,
        }
    );
    return c.json(entityResponse("order", order));
});

export { router };
