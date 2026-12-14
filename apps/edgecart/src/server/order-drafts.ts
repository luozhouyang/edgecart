import { readJsonWithSchema } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    applyPromotionSchema,
    cartCustomerSchema,
    convertDraftOrderSchema,
    createDraftOrderItemSchema,
    createDraftOrderSchema,
    shippingMethodSchema,
    updateCartSchema,
    updateDraftOrderItemSchema,
    updateDraftOrderRegionSchema,
} from "@edgecart/api-schemas";
import {
    addDraftLineItemForStore,
    addDraftShippingMethodForStore,
    applyDraftPromotionForStore,
    convertDraftOrderForStore,
    CommerceError,
    commerceErrorLike,
    createDraftOrderForStore,
    deletedResponse,
    deleteDraftLineItemForStore,
    deleteDraftOrderForStore,
    deleteDraftShippingMethodForStore,
    entityResponse,
    getDraftOrderForStore,
    isGiftCardOrderMissingError,
    issueGiftCardsForOrder,
    listDraftOrdersForStore,
    listResponse,
    parseGiftCardPreviousKeys,
    parseListParams,
    removeDraftPromotionForStore,
    updateDraftCustomerForStore,
    updateDraftLineItemForStore,
    updateDraftOrderForStore,
    updateDraftRegionForStore,
} from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/orders/drafts",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "display_id"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });
        const result = await listDraftOrdersForStore(
            c.get("db"),
            c.get("storeId")!,
            params
        );
        return c.json(
            listResponse("orders", result.orders, result.count, params)
        );
    }
);

router.post(
    "/orders/drafts",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createDraftOrderSchema);
        const draft = await createDraftOrderForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(draft, 201);
    }
);

router.get(
    "/orders/drafts/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const draft = await getDraftOrderForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(draft);
    }
);

router.delete(
    "/orders/drafts/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = c.req.param("id");
        await deleteDraftOrderForStore(
            c.get("db"),
            c.get("storeId")!,
            id
        );
        return c.json(deletedResponse(id, "order"));
    }
);

// Address, email, locale and metadata edits. The draft's hidden cart owns
// these fields, so the cart service remains the single pricing path.
router.post(
    "/orders/drafts/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateCartSchema);
        const draft = await updateDraftOrderForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(draft);
    }
);

router.post(
    "/orders/drafts/:id/customer",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, cartCustomerSchema);
        const draft = await updateDraftCustomerForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(draft);
    }
);

router.delete(
    "/orders/drafts/:id/customer",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const draft = await updateDraftCustomerForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            { customerId: null }
        );
        return c.json(draft);
    }
);

router.post(
    "/orders/drafts/:id/region",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateDraftOrderRegionSchema);
        const draft = await updateDraftRegionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(draft);
    }
);

router.delete(
    "/orders/drafts/:id/region",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const draft = await updateDraftRegionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            { regionId: null }
        );
        return c.json(draft);
    }
);

router.post(
    "/orders/drafts/:id/shipping-methods",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, shippingMethodSchema);
        const draft = await addDraftShippingMethodForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(draft, 201);
    }
);

router.delete(
    "/orders/drafts/:id/shipping-methods/:methodId",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const draft = await deleteDraftShippingMethodForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("methodId")
        );
        return c.json(draft);
    }
);

router.post(
    "/orders/drafts/:id/promotions",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, applyPromotionSchema);
        const draft = await applyDraftPromotionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(draft, 201);
    }
);

router.delete(
    "/orders/drafts/:id/promotions/:promotionId",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const draft = await removeDraftPromotionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("promotionId")
        );
        return c.json(draft);
    }
);

router.post(
    "/orders/drafts/:id/convert",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, convertDraftOrderSchema);
        const draftId = c.req.param("id");
        const storeId = c.get("storeId")!;
        let requiresEncryption = false;
        try {
            const draft = await getDraftOrderForStore(
                c.get("db"),
                storeId,
                draftId
            );
            requiresEncryption = draft.cart.items.some(
                (item) => item.isGiftcard
            );
        } catch (error) {
            // A missing draft (including an idempotent conversion replay) is
            // resolved by convertDraftOrderForStore itself; transient read
            // errors must not be swallowed.
            const commerceError = commerceErrorLike(error);
            if (!commerceError || commerceError.type !== "not_found") {
                throw error;
            }
        }
        if (requiresEncryption && !c.env.GIFT_CARD_ENCRYPTION_KEY) {
            throw new CommerceError(
                "unexpected_state",
                "GIFT_CARD_ENCRYPTION_KEY is required to sell gift cards",
                "gift_card_encryption_required"
            );
        }
        const order = await convertDraftOrderForStore(
            c.get("db"),
            storeId,
            draftId,
            body
        );
        // A manual conversion captures the full order in the same batch, so
        // any gift-card lines are paid and must be issued here. Pending
        // conversions return before capture and issue from the capture path.
        try {
            await issueGiftCardsForOrder(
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
        } catch (error) {
            if (isGiftCardOrderMissingError(error)) {
                console.error(
                    `[gift-cards] skipping issuance for deleted order ${order.id} after draft conversion`
                );
            } else {
                throw error;
            }
        }
        return c.json(entityResponse("order", order));
    }
);

router.post(
    "/orders/drafts/:id/items",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createDraftOrderItemSchema);
        const draft = await addDraftLineItemForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(draft, 201);
    }
);

router.post(
    "/orders/drafts/:id/items/:lineId",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateDraftOrderItemSchema);
        const draft = await updateDraftLineItemForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("lineId"),
            body
        );
        return c.json(draft);
    }
);

router.delete(
    "/orders/drafts/:id/items/:lineId",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const lineId = await deleteDraftLineItemForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            c.req.param("lineId")
        );
        return c.json(deletedResponse(lineId, "line_item"));
    }
);

export { router };
