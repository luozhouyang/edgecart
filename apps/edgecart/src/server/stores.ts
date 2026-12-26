import { readJsonWithSchema } from "@/server/http";
import { createStoreSchema, updateStoreSchema } from "@edgecart/api-schemas";
import { isPlatformAdminEmail } from "@/server/middlewares/platform-admin";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import { ensureDeploymentStoreForUser } from "@/server/store-bootstrap";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { CommerceError, createStoreForUser, deletedResponse, deleteStoreForUser, entityResponse, errorBody, getStoreById, listResponse, listStoresForUser, parseListParams, updateStoreForUser } from "@edgecart/commerce";
import type { CreateStoreRequest, UpdateStoreRequest } from "@edgecart/contract";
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
    const body = await readJsonWithSchema(c, createStoreSchema);
    const store = await createStoreForUser(
        c.get("db"),
        c.get("session")!.user.id,
        body
    );
    return c.json(entityResponse("store", store), 201);
});

/**
 * Single-store admin bootstrap. Returns the deployment store and creates it
 * on the first visit. Registered before `/stores/:id` so "bootstrap" is not
 * parsed as a store id.
 */
router.post("/stores/bootstrap", requireSession, async (c) => {
    try {
        const result = await ensureDeploymentStoreForUser(
            c.get("db"),
            c.get("session")!.user.id
        );
        return c.json({
            ...result,
            isPlatformAdmin: isPlatformAdminEmail(
                c.env,
                c.get("session")?.user.email
            ),
        });
    } catch (error) {
        // `not_allowed` maps to 400 in the shared error table, but this state
        // is an authorization failure: the store exists and the user is not a
        // member. Keep the code stable for the admin UI.
        if (
            error instanceof CommerceError &&
            error.code === "store_membership_required"
        ) {
            return c.json(
                errorBody("not_allowed", error.message, error.code),
                403
            );
        }
        throw error;
    }
});

router.post(
    "/stores/:id",
    requireSession,
    requireStore("param", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, updateStoreSchema);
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
