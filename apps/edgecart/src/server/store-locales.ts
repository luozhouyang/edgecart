import { readJsonWithSchema } from "@/server/http";
import { createStoreLocaleSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { createStoreLocaleForStore, deletedResponse, deleteStoreLocaleForStore, entityResponse, listStoreLocalesForStore, setDefaultStoreLocaleForStore } from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/store-locales",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const locales = await listStoreLocalesForStore(
            c.get("db"),
            c.get("storeId")!
        );
        return c.json({ locales });
    }
);

router.post(
    "/store-locales",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const { localeCode } = await readJsonWithSchema(
            c,
            createStoreLocaleSchema
        );
        const locale = await createStoreLocaleForStore(
            c.get("db"),
            c.get("storeId")!,
            localeCode
        );
        return c.json(entityResponse("locale", locale), 201);
    }
);

router.post(
    "/store-locales/:id/default",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const locale = await setDefaultStoreLocaleForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(entityResponse("locale", locale));
    }
);

router.delete(
    "/store-locales/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = await deleteStoreLocaleForStore(
            c.get("db"),
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json(deletedResponse(id, "locale"));
    }
);

export { router };
