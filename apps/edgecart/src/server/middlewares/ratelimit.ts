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

/** Failed redemptions allowed per cart and window. */
export const GIFT_CARD_CART_FAILURE_LIMIT = 10;
/** Failed redemptions allowed per hashed IP and window (cart-rotation cap). */
export const GIFT_CARD_IP_FAILURE_LIMIT = 30;
export const GIFT_CARD_FAILURE_WINDOW_MS = 15 * 60 * 1000;

export interface GiftCardRateLimitClaim {
    storeId: string;
    /** Store-scoped, opaque bucket key (cart id or hashed IP). */
    bucket: string;
    windowStart: number;
}

export interface GiftCardAttemptLimit {
    allowed: boolean;
    /**
     * Slots already claimed by this attempt. They stay consumed on failure
     * and are released after a successful redemption.
     */
    claims: GiftCardRateLimitClaim[];
    ipHash: string;
    windowStart: number;
    blockedBy: "cart" | "ip" | "unavailable" | null;
}

/**
 * Storefront gift-card failure limiter.
 *
 * Two store-scoped buckets are claimed atomically before the redemption is
 * attempted:
 * - `giftcard:<store>:cart:<cartId>`: 10 failures / 15 minutes
 * - `giftcard:<store>:ip:<sha256(ip)>`: 30 failures / 15 minutes, so
 *   rotating cart ids cannot turn one caller into an unlimited oracle.
 *
 * The conditional upsert only increments while the window count is below the
 * limit, which bounds concurrent bursts instead of relying on a read-then-
 * write check. A successful redemption releases both claims, keeping the
 * net accounting failure-only. Buckets never contain the code, and raw IPs
 * are hashed before they reach D1 or logs.
 *
 * Cloudflare's rate-limit binding only supports 10s/60s windows, which is why
 * this table-backed fixed window exists.
 */
export async function claimGiftCardAttempt(
    storeId: string,
    cartId: string,
    ip: string
): Promise<GiftCardAttemptLimit> {
    const ipHash = await hashRequestIp(ip);
    const windowStart =
        Math.floor(Date.now() / GIFT_CARD_FAILURE_WINDOW_MS) *
        GIFT_CARD_FAILURE_WINDOW_MS;
    const cartBucket = `giftcard:${storeId}:cart:${cartId}`;
    const ipBucket = `giftcard:${storeId}:ip:${ipHash}`;
    const claims: GiftCardRateLimitClaim[] = [];

    try {
        const cartClaimed = await claimStorefrontRateLimitSlot(
            storeId,
            cartBucket,
            windowStart,
            GIFT_CARD_CART_FAILURE_LIMIT
        );
        if (!cartClaimed) {
            return {
                allowed: false,
                claims,
                ipHash,
                windowStart,
                blockedBy: "cart",
            };
        }
        claims.push({ storeId, bucket: cartBucket, windowStart });

        const ipClaimed = await claimStorefrontRateLimitSlot(
            storeId,
            ipBucket,
            windowStart,
            GIFT_CARD_IP_FAILURE_LIMIT
        );
        if (!ipClaimed) {
            await releaseGiftCardClaims(claims);
            return {
                allowed: false,
                claims: [],
                ipHash,
                windowStart,
                blockedBy: "ip",
            };
        }
        claims.push({ storeId, bucket: ipBucket, windowStart });

        await purgeStorefrontRateLimits(storeId, windowStart);
        return {
            allowed: true,
            claims,
            ipHash,
            windowStart,
            blockedBy: null,
        };
    } catch (error) {
        // Fail closed: a broken limiter must not turn redemption into an
        // unthrottled guessing oracle.
        await releaseGiftCardClaims(claims);
        console.error("Gift card rate limit check failed", {
            storeId,
            cartId,
            ipHash,
            error,
        });
        return {
            allowed: false,
            claims: [],
            ipHash,
            windowStart,
            blockedBy: "unavailable",
        };
    }
}

/** Hono wrapper for the redeem route; the caller verifies cart ownership. */
export async function enforceGiftCardAttemptLimit(
    c: Context<HonoRuntimeContext>,
    cartId: string
): Promise<GiftCardAttemptLimit> {
    const storeId = c.get("storeId");
    if (!storeId) {
        return {
            allowed: false,
            claims: [],
            ipHash: "",
            windowStart: 0,
            blockedBy: "unavailable",
        };
    }
    return await claimGiftCardAttempt(storeId, cartId, requestIp(c));
}

/**
 * Releases slots claimed for an attempt that succeeded. A failed redemption
 * deliberately leaves them consumed.
 */
export async function releaseGiftCardAttempt(
    limit: GiftCardAttemptLimit
): Promise<void> {
    await releaseGiftCardClaims(limit.claims);
}

async function claimStorefrontRateLimitSlot(
    storeId: string,
    bucket: string,
    windowStart: number,
    limit: number
): Promise<boolean> {
    const row = await env.DB.prepare(
        `INSERT INTO storefront_rate_limit (store_id, bucket, window_start, count)
         VALUES (?, ?, ?, 1)
         ON CONFLICT(store_id, bucket) DO UPDATE SET
           count = CASE
             WHEN storefront_rate_limit.window_start = excluded.window_start
               THEN storefront_rate_limit.count + 1
             ELSE 1
           END,
           window_start = excluded.window_start
         WHERE storefront_rate_limit.window_start <> excluded.window_start
            OR storefront_rate_limit.count < ?
         RETURNING count`
    )
        .bind(storeId, bucket, windowStart, limit)
        .first<{ count: number }>();
    return row !== null && row !== undefined;
}

async function releaseGiftCardClaims(
    claims: GiftCardRateLimitClaim[]
): Promise<void> {
    for (const claim of claims) {
        try {
            await env.DB.prepare(
                `UPDATE storefront_rate_limit
                 SET count = count - 1
                 WHERE store_id = ? AND bucket = ? AND window_start = ?
                   AND count > 0`
            )
                .bind(claim.storeId, claim.bucket, claim.windowStart)
                .run();
        } catch (error) {
            // A success that cannot give its slot back is conservative; do
            // not fail the redemption response because of it.
            console.error("Failed to release gift card rate limit slot", {
                storeId: claim.storeId,
                bucket: claim.bucket,
                error,
            });
        }
    }
}

async function purgeStorefrontRateLimits(
    storeId: string,
    windowStart: number
): Promise<void> {
    try {
        await env.DB.prepare(
            "DELETE FROM storefront_rate_limit WHERE store_id = ? AND window_start < ?"
        )
            .bind(storeId, windowStart)
            .run();
    } catch (error) {
        console.error("Failed to purge expired storefront rate limits", {
            storeId,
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
