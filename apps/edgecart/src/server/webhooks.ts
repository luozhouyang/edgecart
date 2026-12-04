import { readJsonWithSchema } from "@/server/http";
import { createWebhookEndpointSchema, updateWebhookEndpointSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { createWebhookEndpointForStore, deletedResponse, deleteWebhookEndpointForStore, entityResponse, getWebhookEndpointForStore, listResponse, listWebhookDeliveriesForStore, listWebhookEndpointsForStore, parseListParams, rotateWebhookEndpointSecretForStore, updateWebhookEndpointForStore } from "@edgecart/commerce";
import type { CreateWebhookEndpointRequest, UpdateWebhookEndpointRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/webhook-endpoints",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const result = await listWebhookEndpointsForStore(
            c.get("db"),
            c.get("storeId")!
        );
        return c.json({
            webhook_endpoints: result.webhookEndpoints,
            count: result.count,
        });
    }
);

router.post(
    "/webhook-endpoints",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createWebhookEndpointSchema);
        const endpoint = await createWebhookEndpointForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("webhook_endpoint", endpoint), 201);
    }
);

router.get(
    "/webhook-endpoints/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const endpoint = await getWebhookEndpointForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("webhook_endpoint", endpoint));
    }
);

router.post(
    "/webhook-endpoints/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateWebhookEndpointSchema);
        const endpoint = await updateWebhookEndpointForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("webhook_endpoint", endpoint));
    }
);

router.delete(
    "/webhook-endpoints/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteWebhookEndpointForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse("webhook_endpoint", id));
    }
);

router.post(
    "/webhook-endpoints/:id/rotate-secret",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const endpoint = await rotateWebhookEndpointSecretForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("webhook_endpoint", endpoint));
    }
);

router.get(
    "/webhook-deliveries",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });
        const result = await listWebhookDeliveriesForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                endpointId: c.req.query("endpoint_id") || undefined,
                status: c.req.query("status") || undefined,
            }
        );
        return c.json(
            listResponse(
                "webhook_deliveries",
                result.webhookDeliveries,
                result.count,
                params
            )
        );
    }
);

export { router };
