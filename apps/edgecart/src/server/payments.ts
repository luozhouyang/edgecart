import { getDb } from "@/server/db";
import { readJson } from "@/server/http";
import { requirePublishableKey } from "@/server/middlewares/publishable-key";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    authorizePaymentSessionForStore,
    capturePaymentForStore,
    CommerceError,
    createPaymentCollectionForStore,
    createPaymentSessionForStore,
    entityResponse,
    getPaymentCollectionForStore,
    getPaymentForStore,
    listPaymentCollectionsForStore,
    listPaymentsForStore,
    listResponse,
    parseListParams,
    recordPaymentWebhookEvent,
    refundPaymentForStore,
} from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.post(
    "/store/payment-collections",
    requirePublishableKey,
    async (c) => {
        const body = await readJson(c);
        const collection = await createPaymentCollectionForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(
            entityResponse("payment_collection", collection),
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
        return c.json(entityResponse("payment_collection", collection));
    }
);

router.post(
    "/store/payment-collections/:id/sessions",
    requirePublishableKey,
    async (c) => {
        const body = await readJson(c);
        const collection = await createPaymentSessionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("payment_collection", collection), 201);
    }
);

router.post(
    "/store/payment-sessions/:id/authorize",
    requirePublishableKey,
    async (c) => {
        const collection = await authorizePaymentSessionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("payment_collection", collection));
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
            { status: c.req.query("status") || undefined }
        );

        return c.json(
            listResponse(
                "payment_collections",
                result.paymentCollections,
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
        return c.json(entityResponse("payment_collection", collection));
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
                    c.req.query("payment_collection_id") || undefined,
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
        const body = await readJson(c);
        const collection = await capturePaymentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(
            entityResponse("payment_collection", collection)
        );
    }
);

router.post(
    "/payments/:id/refund",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJson(c);
        const collection = await refundPaymentForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(
            entityResponse("payment_collection", collection)
        );
    }
);

router.post("/payments/webhooks/:provider", async (c) => {
    c.set("db", getDb());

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

    const body = await readJson(c);
    const payload = body as Record<string, unknown>;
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
