import { HonoRuntimeContext } from "@/types/hono-runtime";
import { errorBody } from "@edgecart/commerce";
import { env } from "cloudflare:workers";
import { Context } from "hono";
import { createMiddleware } from "hono/factory";

export type RateLimitMode = "basic" | "strict";

export const rateLimit = (mode: RateLimitMode) => {
    return createMiddleware(async (c: Context<HonoRuntimeContext>, next) => {
        const ip = c.req.header("CF-Connecting-IP")
            || c.req.header("X-Forwarded-For")
            || c.req.header("X-Real-IP")
            || c.req.header("Remote-Addr")
            || "0.0.0.0";
        // TODO: resolve session from better-auth api if needed.
        const session = c.get("session");
        const key = session?.user ? `${ip}/${session.user.id}` : ip;
        const limiter = mode === "basic"
            ? env.EDGECART_ADMIN_BASIC_RATELIMITER
            : env.EDGECART_ADMIN_STRICT_RATELIMITER;
        try {
            const { success } = await limiter.limit({ key: key });
            if (!success) {
                console.log(`Rate limit exceeded for key: ${key}`);
                return c.json(
                    errorBody("not_allowed", "Rate limit exceeded", "rate_limit_exceeded"),
                    429
                );
            }
        } catch (error) {
            return c.json(errorBody("unknown_error", "Rate limit error"), 500);
        }
        await next();
    });
}
