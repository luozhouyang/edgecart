import { readJsonWithSchema } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    createDraftOrderItemSchema,
    createDraftOrderSchema,
    updateDraftOrderItemSchema,
} from "@edgecart/api-schemas";
import {
    addDraftLineItemForStore,
    createDraftOrderForStore,
    deletedResponse,
    deleteDraftLineItemForStore,
    deleteDraftOrderForStore,
    getDraftOrderForStore,
    listDraftOrdersForStore,
    listResponse,
    parseListParams,
    updateDraftLineItemForStore,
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
