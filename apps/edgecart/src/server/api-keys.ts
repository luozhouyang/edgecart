import { readJson } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    API_KEY_TYPES,
    CommerceError,
    createApiKeyForStore,
    deletedResponse,
    deleteApiKeyForStore,
    entityResponse,
    listApiKeysForStore,
    listResponse,
    parseListParams,
    type ApiKeyType,
    type CreateApiKeyRequest,
} from "@edgecart/commerce";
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
        const body = await readJson<CreateApiKeyRequest>(c);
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
