import { readJsonWithSchema } from "@/server/http";
import { createRegionSchema, updateRegionSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { createRegionForStore, deletedResponse, deleteRegionForStore, entityResponse, getRegionById, listRegionsForStore, listResponse, parseListParams, updateRegionForStore } from "@edgecart/commerce";
import type { CreateRegionRequest, UpdateRegionRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/regions",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "name"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listRegionsForStore(
            c.get("db"),
            c.get("storeId")!,
            params
        );

        return c.json(
            listResponse("regions", result.regions, result.count, params)
        );
    }
);

router.post(
    "/regions",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createRegionSchema);
        const region = await createRegionForStore(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("region", region), 201);
    }
);

router.get(
    "/regions/:id",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const region = await getRegionById(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("region", region));
    }
);

router.post(
    "/regions/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateRegionSchema);
        const region = await updateRegionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id"),
            body
        );
        return c.json(entityResponse("region", region));
    }
);

router.delete(
    "/regions/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteRegionForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "region"));
    }
);

export { router };
