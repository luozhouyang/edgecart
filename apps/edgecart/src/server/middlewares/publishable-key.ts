import { getDb } from "@/server/db";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    CommerceError,
    authenticatePublishableKey,
} from "@edgecart/commerce";
import { createMiddleware } from "hono/factory";

/**
 * Storefront authentication: publishable API key -> sales channels -> store.
 * Never falls back to the admin session.
 */
export const requirePublishableKey = createMiddleware<HonoRuntimeContext>(
    async (c, next) => {
        const rawToken = c.req.header("x-publishable-api-key");

        if (!rawToken) {
            throw new CommerceError(
                "unauthorized",
                "x-publishable-api-key header is required"
            );
        }

        const db = getDb();
        const auth = await authenticatePublishableKey(db, rawToken);

        c.set("db", db);
        c.set("storeId", auth.storeId);
        c.set("salesChannelIds", auth.salesChannelIds);
        c.set("apiKeyId", auth.apiKeyId);
        await next();
    }
);
