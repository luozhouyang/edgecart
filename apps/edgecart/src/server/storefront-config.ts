import { getDb } from "@/server/db";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { CommerceError, resolveStorefrontConfig } from "@edgecart/commerce";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

/**
 * Key-free storefront bootstrap. A browser cannot send a publishable key
 * before it has one, so this route resolves the deployment's store and
 * returns the public publishable token (creating one for legacy stores on
 * first load). It must never expose admin data or provider secrets.
 */
router.get("/storefront-config", async (c) => {
    const db = getDb();
    const handle = c.req.query("handle") || undefined;

    try {
        const config = await resolveStorefrontConfig(
            db,
            handle,
            c.req.header("host") ?? undefined
        );
        return c.json(config);
    } catch (error) {
        if (error instanceof CommerceError && error.type === "not_found") {
            throw new CommerceError(
                "not_found",
                "No active store is available for this deployment",
                "store_not_configured"
            );
        }
        throw error;
    }
});

export { router };
