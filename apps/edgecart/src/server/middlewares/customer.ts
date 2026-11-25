import { authServer } from "@/lib/auth";
import { getDb } from "@/server/db";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { getCustomerIdByAuthUserForStore } from "@edgecart/commerce";
import { createMiddleware } from "hono/factory";

/**
 * Resolves an optional buyer identity from the Better Auth session. Storefront
 * routes stay public for guests; this middleware only records the matching
 * customer id for the current store so order and cart ownership can be checked.
 */
export const resolveCustomer = createMiddleware<HonoRuntimeContext>(
    async (c, next) => {
        const db = c.get("db") ?? getDb();
        c.set("db", db);

        const storeId = c.get("storeId");
        if (!storeId) {
            await next();
            return;
        }

        let userId: string | undefined;
        try {
            const auth = await authServer();
            const session = await auth.api.getSession({
                headers: c.req.raw.headers,
            });
            userId = session?.user.id;
        } catch (error) {
            console.error("Error resolving storefront customer:", error);
        }

        if (userId) {
            const customerId = await getCustomerIdByAuthUserForStore(
                db,
                storeId,
                userId
            );
            if (customerId) {
                c.set("customerId", customerId);
            }
        }

        await next();
    }
);
