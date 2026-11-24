import { authServer } from "@/lib/auth";
import { getDb } from "@/server/db";
import type { BetterAuthSession, HonoRuntimeContext } from "@/types/hono-runtime";
import { CommerceError } from "@edgecart/commerce";
import { createMiddleware } from "hono/factory";

export const requireSession = createMiddleware<HonoRuntimeContext>(
    async (c, next) => {
        const auth = await authServer();

        let session: BetterAuthSession | null = null;
        try {
            session = (await auth.api.getSession({
                headers: c.req.raw.headers,
            })) as BetterAuthSession | null;
        } catch (error) {
            console.error("Error getting session:", error);
        }

        if (!session) {
            throw new CommerceError("unauthorized", "Unauthorized");
        }

        c.set("session", session);
        c.set("db", getDb());
        await next();
    }
);
