import { HonoRuntimeContext } from "@/types/hono-runtime";
import { errorBody } from "@edgecart/commerce";
import { env } from "cloudflare:workers";
import { Context } from "hono";
import { createMiddleware } from "hono/factory";

export type RateLimitMode = "basic" | "strict";

/** Best-effort caller address; never log or persist the raw value. */
export function requestIp(c: Context<HonoRuntimeContext>): string {
    return c.req.header("CF-Connecting-IP")
        || c.req.header("X-Forwarded-For")
        || c.req.header("X-Real-IP")
        || c.req.header("Remote-Addr")
        || "0.0.0.0";
}

/** SHA-256 of the caller address, used in limiter keys and failure logs. */
export async function hashRequestIp(ip: string): Promise<string> {
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(ip)
    );
    return Array.from(new Uint8Array(digest))
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
}

export const GIFT_CARD_FAILURE_LIMIT = 10;
export const GIFT_CARD_FAILURE_WINDOW_MS = 15 * 60 * 1000;

export interface GiftCardAttemptLimit {
    allowed: boolean;
    /** Limiter bucket, safe to log (cart id or hashed IP). */
    key: string;
    ipHash: string;
    /** Fixed window the failure counter belongs to. */
    windowStart: number;
}

/**
 * Storefront gift-card failure limiter: 10 failed redemptions per 15 minutes
 * per cart (falling back to a hashed IP when the cart id is missing).
 *
 * Cloudflare's rate-limit binding only supports 10s/60s windows, so failed
 * attempts are counted in D1. Successful redemptions never consume budget;
 * the caller records a failure only after the redemption is rejected. Buckets
 * never contain the code, and raw IPs are hashed before they reach D1/logs.
 */
export async function enforceGiftCardAttemptLimit(
    c: Context<HonoRuntimeContext>,
    cartId: string | null | undefined
): Promise<GiftCardAttemptLimit> {
    const ipHash = await hashRequestIp(requestIp(c));
    const key = `giftcard:${cartId?.trim() || ipHash}`;
    const windowStart =
        Math.floor(Date.now() / GIFT_CARD_FAILURE_WINDOW_MS) *
        GIFT_CARD_FAILURE_WINDOW_MS;
    try {
        const row = await env.DB.prepare(
            "SELECT count FROM storefront_rate_limit WHERE bucket = ? AND window_start = ?"
        )
            .bind(key, windowStart)
            .first<{ count: number }>();
        const count = row ? Number(row.count) : 0;
        return {
            allowed: count < GIFT_CARD_FAILURE_LIMIT,
            key,
            ipHash,
            windowStart,
        };
    } catch (error) {
        // Fail closed: a broken limiter must not turn redemption into an
        // unthrottled guessing oracle.
        console.error("Gift card rate limit check failed", {
            key,
            storeId: c.get("storeId"),
            ipHash,
            error,
        });
        return { allowed: false, key, ipHash, windowStart };
    }
}

/** Counts one failed redemption attempt against the limiter bucket. */
export async function recordGiftCardFailure(
    limit: GiftCardAttemptLimit
): Promise<void> {
    try {
        await env.DB.prepare(
            `INSERT INTO storefront_rate_limit (bucket, window_start, count)
             VALUES (?, ?, 1)
             ON CONFLICT(bucket) DO UPDATE SET
               count = CASE
                 WHEN storefront_rate_limit.window_start = excluded.window_start
                   THEN storefront_rate_limit.count + 1
                 ELSE 1
               END,
               window_start = excluded.window_start`
        )
            .bind(limit.key, limit.windowStart)
            .run();
        await env.DB.prepare(
            "DELETE FROM storefront_rate_limit WHERE window_start < ?"
        )
            .bind(limit.windowStart)
            .run();
    } catch (error) {
        // Never mask the original redemption error if the counter write fails.
        console.error("Failed to record gift card attempt failure", {
            key: limit.key,
            ipHash: limit.ipHash,
            error,
        });
    }
}

export const rateLimit = (mode: RateLimitMode) => {
    return createMiddleware(async (c: Context<HonoRuntimeContext>, next) => {
        const ip = requestIp(c);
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
