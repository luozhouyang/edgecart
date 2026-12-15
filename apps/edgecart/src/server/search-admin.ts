import {
    parseRequest,
    readTextLimited,
} from "@/server/http";
import { searchRebuildSchema } from "@edgecart/api-schemas";
import { markRequestAudited } from "@/server/middlewares/observability";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    CommerceError,
    rebuildAllProductSearchDocsForStore,
    recordAuditLog,
} from "@edgecart/commerce";
import { Hono } from "hono";
import type { Context } from "hono";

const router = new Hono<HonoRuntimeContext>();

/**
 * Reads an optional JSON body. An empty body means a full rebuild.
 */
async function readOptionalRebuildBody(
    c: Context<HonoRuntimeContext>
): Promise<{ locale?: string }> {
    const text = await readTextLimited(c);
    if (text.trim() === "") {
        return {};
    }

    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        throw new CommerceError(
            "invalid_data",
            "Request body must be valid JSON"
        );
    }
    return parseRequest(searchRebuildSchema, value);
}

router.post(
    "/admin/search/rebuild",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const { locale } = await readOptionalRebuildBody(c);
        const db = c.get("db");
        const storeId = c.get("storeId")!;
        const result = await rebuildAllProductSearchDocsForStore(
            db,
            storeId,
            locale === undefined ? undefined : { locale }
        );

        try {
            await recordAuditLog(db, {
                storeId,
                actorId: c.get("session")!.user.id,
                actorType: "user",
                method: "POST",
                path: c.req.path,
                resource: "search",
                statusCode: 200,
                requestId: c.get("requestId") ?? null,
                ip:
                    c.req.header("cf-connecting-ip") ??
                    c.req.header("x-forwarded-for") ??
                    null,
                userAgent: c.req.header("user-agent") ?? null,
                metadata: {
                    locale: locale ?? null,
                    products: result.products,
                    locales: result.locales,
                },
            });
            markRequestAudited(c);
        } catch (error) {
            console.error("Failed to write search rebuild audit log", error);
        }

        return c.json(result);
    }
);

export { router };
