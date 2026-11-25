import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    CommerceError,
    ORDER_STATUSES,
    buildFilterConditions,
    entityResponse,
    getOrderById,
    listOrdersForStore,
    listResponse,
    order as orderTable,
    parseListParams,
    type OrderStatus,
} from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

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
                customerId: c.req.query("customer_id") || undefined,
                email: c.req.query("email") || undefined,
                extra: buildFilterConditions(
                    new URL(c.req.url).searchParams,
                    {
                        status: { column: orderTable.status },
                        email: { column: orderTable.email },
                        customer_id: { column: orderTable.customerId },
                        display_id: {
                            column: orderTable.displayId,
                            type: "number",
                        },
                        created_at: {
                            column: orderTable.createdAt,
                            type: "date",
                        },
                        updated_at: {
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
            c.req.param("id")
        );
        return c.json(entityResponse("order", order));
    }
);

export { router };
