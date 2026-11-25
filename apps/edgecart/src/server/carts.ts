import { readJson } from "@/server/http";
import { resolveCustomer } from "@/server/middlewares/customer";
import { requirePublishableKey } from "@/server/middlewares/publishable-key";
import { resolvePaymentProvider } from "@/server/payment-providers";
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
} from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.use("/store/carts/*", requirePublishableKey);
router.use("/store/carts", requirePublishableKey);
router.use("/store/orders/*", requirePublishableKey);

router.post("/store/carts", async (c) => {
    const body = await readJson(c);
    const cart = await createCartForStore(
        c.get("db"),
        c.get("storeId")!,
        c.get("salesChannelIds")!,
        body
    );
    return c.json(entityResponse("cart", cart), 201);
});

router.get("/store/carts/:id", async (c) => {
    const cart = await getCartForStore(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id")
    );
    return c.json(entityResponse("cart", cart));
});

router.post("/store/carts/:id", async (c) => {
    const body = await readJson(c);
    const cart = await updateCartForStore(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        body
    );
    return c.json(entityResponse("cart", cart));
});

router.post("/store/carts/:id/line-items", async (c) => {
    const body = await readJson(c);
    const cart = await addLineItemToCart(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        body,
        { salesChannelIds: c.get("salesChannelIds") ?? [] }
    );
    return c.json(entityResponse("cart", cart), 201);
});

router.post("/store/carts/:id/line-items/:lineId", async (c) => {
    const body = await readJson(c);
    const cart = await updateCartLineItem(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        c.req.param("lineId"),
        body
    );
    return c.json(entityResponse("cart", cart));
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
    const body = await readJson(c);
    const cart = await addCartShippingMethod(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        body
    );
    return c.json(entityResponse("cart", cart), 201);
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
    const body = await readJson(c);
    const cart = await applyCartPromotion(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        body
    );
    return c.json(entityResponse("cart", cart), 201);
});

router.delete("/store/carts/:id/promotions/:promotionId", async (c) => {
    const cart = await removeCartPromotion(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        c.req.param("promotionId")
    );
    return c.json(entityResponse("cart", cart));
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
        const cart = await setCartCustomer(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            { customer_id: customerId }
        );
        return c.json(entityResponse("cart", cart));
    }
);

router.post("/store/carts/:id/complete", async (c) => {
    const order = await completeCartForStore(
        c.get("db"),
        c.get("storeId")!,
        c.req.param("id"),
        {
            idempotencyKey: c.req.header("Idempotency-Key"),
            requestPath: c.req.path,
            requestMethod: "POST",
            actorId: c.get("apiKeyId"),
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
