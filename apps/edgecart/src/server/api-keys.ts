import { readJsonWithSchema } from "@/server/http";
import { API_KEY_TYPES } from "@edgecart/contract";
import { createApiKeySchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { CommerceError, createApiKeyForStore, deletedResponse, deleteApiKeyForStore, entityResponse, listApiKeysForStore, listResponse, parseListParams } from "@edgecart/commerce";
import type { CreateApiKeyRequest, ApiKeyType } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

function readType(value: string | undefined): ApiKeyType | undefined {
    if (!value) {
        return undefined;
    }
    if (!API_KEY_TYPES.includes(value as ApiKeyType)) {
        throw new CommerceError(
            "invalid_data",
            `type must be one of: ${API_KEY_TYPES.join(", ")}`
        );
    }
    return value as ApiKeyType;
}

router.get(
    "/api-keys",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const params = parseListParams(c.req.query(), {
            defaultLimit: 20,
            allowedOrder: ["created_at", "updated_at", "title"],
            defaultOrder: { field: "created_at", direction: "desc" },
        });

        const result = await listApiKeysForStore(
            c.get("db"),
            c.get("storeId")!,
            params,
            { type: readType(c.req.query("type")) }
        );

        return c.json(
            listResponse("api_keys", result.apiKeys, result.count, params)
        );
    }
);

router.post(
    "/api-keys",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonWithSchema(c, createApiKeySchema);
        const apiKey = await createApiKeyForStore(
            c.get("db"),
            c.get("storeId")!,
            c.get("session")!.user.id,
            body
        );
        return c.json(entityResponse("api_key", apiKey), 201);
    }
);

router.delete(
    "/api-keys/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteApiKeyForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "api_key"));
    }
);

export { router };
