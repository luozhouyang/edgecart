import { resolvePaymentProvider } from "@/server/payment-providers";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { CommerceError, archiveOrderForStore, assertPurchasedGiftCardsUnusedForOrder, buildFilterConditions, cancelOrderForStore, deletedResponse, deleteOrderForStore, entityResponse, getOrderById, hasStoreRole, listOrdersForStore, listResponse, order as orderTable, parseGiftCardPreviousKeys, parseListParams, reconcileGiftCardsForOrder } from "@edgecart/commerce";
import { ORDER_STATUSES } from "@edgecart/contract";
import type { StoreRole } from "@edgecart/contract";
import type { OrderStatus } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

function readWithDeleted(
    value: string | undefined,
    role: StoreRole | undefined
): boolean {
    if (value !== "true") {
        return false;
    }
    if (!role || !hasStoreRole(role, "admin")) {
        throw new CommerceError(
            "not_allowed",
            "withDeleted requires a store admin"
        );
    }
    return true;
}

function readStatus(value: string | undefined): OrderStatus | undefined {
    if (!value) {
        return undefined;
    }
    if (!ORDER_STATUSES.includes(value as OrderStatus)) {
        throw new CommerceError(
            "invalid_data",
            `status must be one of: ${ORDER_STATUSES.join(", ")}`
        );
    }
    return value as OrderStatus;
}

router.get(
    "/orders",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "display_id"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listOrdersForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                status: readStatus(c.req.query("status")),
                customerId: c.req.query("customerId") || undefined,
                email: c.req.query("email") || undefined,
                withDeleted: readWithDeleted(
                    c.req.query("withDeleted"),
                    c.get("membership")?.role
                ),
                extra: buildFilterConditions(
                    new URL(c.req.url).searchParams,
                    {
                        status: { column: orderTable.status },
                        paymentStatus: {
                            column: orderTable.paymentStatus,
                        },
                        fulfillmentStatus: {
                            column: orderTable.fulfillmentStatus,
                        },
                        email: { column: orderTable.email },
                        customerId: { column: orderTable.customerId },
                        displayId: {
                            column: orderTable.displayId,
                            type: "number",
                        },
                        createdAt: {
                            column: orderTable.createdAt,
                            type: "date",
                        },
                        updatedAt: {
                            column: orderTable.updatedAt,
                            type: "date",
                        },
                    },
                    new Set([
                        "limit",
                        "offset",
                        "order",
                        "q",
                        "fields",
                    ])
                ),
            }
        );

        return c.json(
            listResponse("orders", result.orders, result.count, params)
        );
    }
);

router.get(
    "/orders/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const order = await getOrderById(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            {
                withDeleted: readWithDeleted(
                    c.req.query("withDeleted"),
                    c.get("membership")?.role
                ),
            }
        );
        return c.json(entityResponse("order", order));
    }
);

router.post(
    "/orders/:id/cancel",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const storeId = c.get("storeId")!;
        const orderId = c.req.param("id");
        const existing = await getOrderById(c.get("db"), storeId, orderId);
        // Cancel/refund reverses the payment that bought the gift cards. If
        // any purchased card was already spent, blocking here prevents the
        // buyer from keeping redeemed value for free.
        if (
            existing.paymentStatus === "captured" ||
            existing.paymentStatus === "partially_captured"
        ) {
            await assertPurchasedGiftCardsUnusedForOrder(
                c.get("db"),
                storeId,
                orderId
            );
        }
        const order = await cancelOrderForStore(
            c.get("db"),
            storeId,
            orderId,
            {
                resolveProvider: (providerId) =>
                    resolvePaymentProvider(providerId, c.env),
            }
        );
        await reconcileGiftCardsForOrder(
            c.get("db"),
            storeId,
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

router.post(
    "/orders/:id/archive",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const order = await archiveOrderForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("order", order));
    }
);

router.delete(
    "/orders/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = c.req.param("id");
        await deleteOrderForStore(c.get("db"), c.get("storeId")!, id);
        return c.json(deletedResponse(id, "order"));
    }
);

export { router };
