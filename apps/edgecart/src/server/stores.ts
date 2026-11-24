import { readJson } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    createStoreForUser,
    deletedResponse,
    deleteStoreForUser,
    entityResponse,
    getStoreById,
    listResponse,
    listStoresForUser,
    parseListParams,
    updateStoreForUser,
} from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get("/stores", requireSession, async (c) => {
    const params = parseListParams(c.req.query(), {
        defaultLimit: 20,
        allowedOrder: ["created_at", "updated_at", "name"],
        defaultOrder: { field: "created_at", direction: "desc" },
    });

    const result = await listStoresForUser(
        c.get("db"),
        c.get("session")!.user.id,
        params
    );

    return c.json(
        listResponse("stores", result.stores, result.count, params)
    );
});

router.get(
    "/stores/:id",
    requireSession,
    requireStore("param", "viewer"),
    async (c) => {
        const store = await getStoreById(c.get("db"), c.get("storeId")!);
        return c.json(entityResponse("store", store));
    }
);

router.post("/stores", requireSession, async (c) => {
    const body = await readJson(c);
    const store = await createStoreForUser(
        c.get("db"),
        c.get("session")!.user.id,
        body
    );
    return c.json(entityResponse("store", store), 201);
});

router.post(
    "/stores/:id",
    requireSession,
    requireStore("param", "admin"),
    async (c) => {
        const body = await readJson(c);
        const store = await updateStoreForUser(
            c.get("db"),
            c.get("storeId")!,
            body
        );
        return c.json(entityResponse("store", store));
    }
);

router.delete(
    "/stores/:id",
    requireSession,
    requireStore("param", "owner"),
    async (c) => {
        const id = await deleteStoreForUser(
            c.get("db"),
            c.get("storeId")!
        );
        return c.json(deletedResponse(id, "store"));
    }
);

export { router };
