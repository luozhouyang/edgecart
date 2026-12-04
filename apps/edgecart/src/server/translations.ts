import { readJsonWithSchema } from "@/server/http";
import { translationSchema } from "@edgecart/api-schemas";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { deletedResponse, deleteTranslationForStore, entityResponse, listTranslationsForStore, upsertTranslationsForStore } from "@edgecart/commerce";
import type { TranslationRequest } from "@edgecart/contract";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.get(
    "/translations",
    requireSession,
    requireStore("header", "viewer"),
    async (c) => {
        const translations = await listTranslationsForStore(
            c.get("db"),
            c.get("storeId")!,
            {
                entityType: c.req.query("entity_type") || undefined,
                entityId: c.req.query("entity_id") || undefined,
                locale: c.req.query("locale") || undefined,
            }
        );
        return c.json({ translations });
    }
);

router.post(
    "/translations",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const translations = await upsertTranslationsForStore(
            c.get("db"),
            c.get("storeId")!,
            await readJsonWithSchema(c, translationSchema)
        );
        return c.json(entityResponse("translations", translations), 201);
    }
);

router.delete(
    "/translations/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const id = c.req.param("id");
        await deleteTranslationForStore(c.get("db"), c.get("storeId")!, id);
        return c.json(deletedResponse(id, "translation"));
    }
);

export { router };
