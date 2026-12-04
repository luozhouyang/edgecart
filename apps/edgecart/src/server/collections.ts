import { readJsonWithSchema } from "@/server/http";
import { createCollectionSchema, updateCollectionSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { createCollectionForStore, deletedResponse, deleteCollectionForStore, entityResponse, getCollectionById, listCollectionsForStore, listResponse, parseListParams, updateCollectionForStore } from "@edgecart/commerce";
import type { CreateCollectionRequest, UpdateCollectionRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/collections",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "title", "handle"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listCollectionsForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            {
                handle: c.req.query("handle") || undefined,
                externalId: c.req.query("external_id") || undefined,
            }
        );

        return c.json(
            listResponse(
                "collections",
                result.collections,
                result.count,
                params
            )
        );
    }
);

router.post(
    "/collections",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createCollectionSchema);
        const collection = await createCollectionForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("collection", collection), 201);
    }
);

router.get(
    "/collections/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const collection = await getCollectionById(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("collection", collection));
    }
);

router.post(
    "/collections/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateCollectionSchema);
        const collection = await updateCollectionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("collection", collection));
    }
);

router.delete(
    "/collections/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteCollectionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "collection"));
    }
);

export { router };
