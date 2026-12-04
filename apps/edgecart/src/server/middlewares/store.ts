import { getDb } from "@/server/db";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { assertStoreMembership, CommerceError } from "@edgecart/commerce";
import type { StoreRole } from "@edgecart/contract";
import { createMiddleware } from "hono/factory";

export type StoreSource = "param" | "header";

/**
 * Resolve the current store from either the `:id` route param or the
 * `x-store-id` header, then verify the signed-in user is a member.
 *
 * Cross-store access returns 404 instead of 403 so store existence is not
 * leaked to non-members.
 */
export const requireStore = (
    source: StoreSource,
    minimumRole: StoreRole = "viewer"
) =>
    createMiddleware<HonoRuntimeContext>(async (c, next) => {
        const session = c.get("session");
        if (!session) {
            throw new CommerceError("unauthorized", "Unauthorized");
        }

        const db = c.get("db") ?? getDb();
        c.set("db", db);

        const storeId =
            source === "param"
                ? c.req.param("id")
                : c.req.header("x-store-id");

        if (!storeId) {
            throw new CommerceError(
                "invalid_data",
                "x-store-id header is required"
            );
        }

        const membership = await assertStoreMembership(
            db,
            session.user.id,
            storeId,
            minimumRole
        );

        c.set("storeId", storeId);
        c.set("membership", membership);
        await next();
    });
