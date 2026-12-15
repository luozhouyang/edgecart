import { readJsonWithSchema } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    confirmOrderEditSchema,
    orderEditActionSchema,
} from "@edgecart/api-schemas";
import {
    addOrderEditActionForStore,
    cancelOrderEditForStore,
    confirmOrderEditForStore,
    createOrderEditForStore,
    entityResponse,
    getOrderEditForStore,
    parseGiftCardPreviousKeys,
    reconcileGiftCardsForOrder,
} from "@edgecart/commerce";
import type { OrderEditActionRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

/**
 * Order edits stage their changes on a hidden working cart. All routes are
 * store-scoped and admin-session protected; the working cart is never exposed
 * through the public storefront cart routes.
 */

router.post(
    "/orders/:id/edits",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const edit = await createOrderEditForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("orderEdit", edit), 201);
    }
);

router.get(
    "/orders/:id/edits/current",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const edit = await getOrderEditForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("orderEdit", edit));
    }
);

router.post(
    "/order-edits/:id/actions",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, orderEditActionSchema);
        const edit = await addOrderEditActionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body as OrderEditActionRequest
        );
        return c.json(entityResponse("orderEdit", edit));
    }
);

router.post(
    "/order-edits/:id/cancel",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const change = await cancelOrderEditForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("orderChange", change));
    }
);

router.post(
    "/order-edits/:id/confirm",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, confirmOrderEditSchema);
        const order = await confirmOrderEditForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            {
                expectedVersion: body.expectedVersion,
                expectedCartUpdatedAt: body.expectedCartUpdatedAt,
                acknowledgeShippedAddressChange:
                    body.acknowledgeShippedAddressChange,
                idempotencyKey:
                    body.idempotencyKey ??
                    c.req.header("Idempotency-Key") ??
                    undefined,
            }
        );
        // An edit can remove gift-card units; disable their cards before the
        // response so the buyer cannot spend a refunded unit.
        await reconcileGiftCardsForOrder(
            c.get("db"),
            c.get("storeId")!,
            order.id,
            {
                encryptionKey: c.env.GIFT_CARD_ENCRYPTION_KEY,
                previousEncryptionKeys: parseGiftCardPreviousKeys(
                    c.env.GIFT_CARD_ENCRYPTION_KEY_PREVIOUS
                ),
            }
        );
        return c.json(entityResponse("order", order));
    }
);

export { router };
