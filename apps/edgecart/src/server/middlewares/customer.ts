import { authServer } from "@/lib/auth";
import { getDb } from "@/server/db";
import type {
    BetterAuthSession,
    HonoRuntimeContext,
} from "@/types/hono-runtime";
import {
    ensureCustomerForAuthUser,
    getCustomerIdByAuthUserForStore,
} from "@edgecart/commerce";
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

/**
 * Like `resolveCustomer`, but creates the store customer record for a signed-in
 * buyer when it does not exist yet. Used when a cart is created or completed so
 * the resulting order is linked to the buyer's account without a separate
 * client round-trip. Failures fall back to a guest checkout.
 */
export const resolveOrCreateCustomer = createMiddleware<HonoRuntimeContext>(
    async (c, next) => {
        const db = c.get("db") ?? getDb();
        c.set("db", db);

        const storeId = c.get("storeId");
        if (!storeId) {
            await next();
            return;
        }

        let session: BetterAuthSession | null = null;
        try {
            const auth = await authServer();
            session = (await auth.api.getSession({
                headers: c.req.raw.headers,
            })) as BetterAuthSession | null;
        } catch (error) {
            console.error("Error resolving storefront customer:", error);
        }

        if (session) {
            c.set("session", session);
            try {
                const nameParts = (session.user.name ?? "")
                    .trim()
                    .split(/\s+/);
                const customer = await ensureCustomerForAuthUser(db, storeId, {
                    authUserId: session.user.id,
                    email: session.user.email,
                    firstName: nameParts[0] || null,
                    lastName:
                        nameParts.length > 1
                            ? nameParts.slice(1).join(" ")
                            : null,
                });
                c.set("customerId", customer.id);
            } catch (error) {
                // A conflicting email link or a transient failure must not
                // stop a purchase; the checkout proceeds as a guest.
                console.error(
                    "Could not link the storefront customer:",
                    error
                );
            }
        }

        await next();
    }
);
