import { readJsonWithSchema, readJsonWithIdempotencyWithSchema } from "@/server/http";
import { createClaimSchema, createExchangeSchema, createReturnSchema, receiveClaimSchema, receiveExchangeSchema, receiveReturnSchema, refundClaimSchema, refundExchangeSchema, refundReturnSchema } from "@edgecart/api-schemas";
import { resolvePaymentProvider } from "@/server/payment-providers";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { cancelOrderChangeForStore, cancelReturnForStore, confirmOrderChangeForStore, createClaimForStore, createExchangeForStore, createReturnForStore, declineOrderChangeForStore, entityResponse, getClaimForStore, getExchangeForStore, getOrderChangeForStore, getReturnForStore, listClaimsForStore, listExchangesForStore, listOrderChangesForStore, listReturnsForStore, parseGiftCardPreviousKeys, receiveClaimForStore, receiveExchangeForStore, receiveReturnForStore, reconcileGiftCardsForOrder, refundClaimForStore, refundExchangeForStore, refundReturnForStore } from "@edgecart/commerce";
import type { CreateClaimRequest, ReceiveClaimRequest, AdditionalItemRequest, ChangeItemRequest, CreateExchangeRequest, CreateReturnRequest, ReceiveExchangeRequest, ReceiveItemRequest, ReceiveReturnRequest, RefundClaimRequest, RefundExchangeRequest, RefundReturnRequest, Metadata } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/orders/:id/returns",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const returns = await listReturnsForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json({ returns });
    }
);

router.post(
    "/orders/:id/returns",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const orderReturn = await createReturnForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithSchema(c, createReturnSchema),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("return", orderReturn), 201);
    }
);

router.get(
    "/returns/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const orderReturn = await getReturnForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("return", orderReturn));
    }
);

router.post(
    "/returns/:id/receive",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const orderReturn = await receiveReturnForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithSchema(c, receiveReturnSchema)
        );
        return c.json(entityResponse("return", orderReturn));
    }
);

router.post(
    "/returns/:id/refund",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const orderReturn = await refundReturnForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithIdempotencyWithSchema(c, refundReturnSchema),
            {
                resolveProvider: (providerId) =>
                    resolvePaymentProvider(providerId, c.env),
            }
        );
        await reconcileGiftCardsForOrder(
            c.get("db"),
            c.get("storeId")!,
            orderReturn.orderId,
            {
                encryptionKey: c.env.GIFT_CARD_ENCRYPTION_KEY,
                previousEncryptionKeys: parseGiftCardPreviousKeys(
                    c.env.GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
                ),
            }
        );
        return c.json(entityResponse("return", orderReturn));
    }
);

router.post(
    "/returns/:id/cancel",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const orderReturn = await cancelReturnForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("return", orderReturn));
    }
);

router.get(
    "/orders/:id/claims",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const claims = await listClaimsForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json({ claims });
    }
);

router.post(
    "/orders/:id/claims",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const claim = await createClaimForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithSchema(c, createClaimSchema),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("claim", claim), 201);
    }
);

router.get(
    "/claims/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const claim = await getClaimForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("claim", claim));
    }
);

router.post(
    "/claims/:id/receive",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const claim = await receiveClaimForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithSchema(c, receiveClaimSchema)
        );
        return c.json(entityResponse("claim", claim));
    }
);

router.post(
    "/claims/:id/refund",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const claim = await refundClaimForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithIdempotencyWithSchema(c, refundClaimSchema),
            {
                resolveProvider: (providerId) =>
                    resolvePaymentProvider(providerId, c.env),
            }
        );
        await reconcileGiftCardsForOrder(
            c.get("db"),
            c.get("storeId")!,
            claim.orderId,
            {
                encryptionKey: c.env.GIFT_CARD_ENCRYPTION_KEY,
                previousEncryptionKeys: parseGiftCardPreviousKeys(
                    c.env.GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
                ),
            }
        );
        return c.json(entityResponse("claim", claim));
    }
);

router.get(
    "/orders/:id/exchanges",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const exchanges = await listExchangesForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json({ exchanges });
    }
);

router.post(
    "/orders/:id/exchanges",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const exchange = await createExchangeForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithSchema(c, createExchangeSchema),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("exchange", exchange), 201);
    }
);

router.get(
    "/exchanges/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const exchange = await getExchangeForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("exchange", exchange));
    }
);

router.post(
    "/exchanges/:id/receive",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const exchange = await receiveExchangeForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithSchema(c, receiveExchangeSchema)
        );
        return c.json(entityResponse("exchange", exchange));
    }
);

router.post(
    "/exchanges/:id/refund",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const exchange = await refundExchangeForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            await readJsonWithIdempotencyWithSchema(c, refundExchangeSchema),
            {
                resolveProvider: (providerId) =>
                    resolvePaymentProvider(providerId, c.env),
            }
        );
        await reconcileGiftCardsForOrder(
            c.get("db"),
            c.get("storeId")!,
            exchange.orderId,
            {
                encryptionKey: c.env.GIFT_CARD_ENCRYPTION_KEY,
                previousEncryptionKeys: parseGiftCardPreviousKeys(
                    c.env.GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
                ),
            }
        );
        return c.json(entityResponse("exchange", exchange));
    }
);

router.get(
    "/orders/:id/order-changes",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const changes = await listOrderChangesForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json({ orderChanges: changes });
    }
);

router.get(
    "/order-changes/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const change = await getOrderChangeForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("orderChange", change));
    }
);

router.post(
    "/order-changes/:id/confirm",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const change = await confirmOrderChangeForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("orderChange", change));
    }
);

router.post(
    "/order-changes/:id/decline",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const change = await declineOrderChangeForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("orderChange", change));
    }
);

router.post(
    "/order-changes/:id/cancel",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const change = await cancelOrderChangeForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.get("session")?.user.id
        );
        return c.json(entityResponse("orderChange", change));
    }
);

export { router };
