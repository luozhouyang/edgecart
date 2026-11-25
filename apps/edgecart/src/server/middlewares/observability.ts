import { getDb } from "@/server/db";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { recordAuditLog } from "@edgecart/commerce";
import { createMiddleware } from "hono/factory";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Adds `x-request-id` and emits one structured log line per request so
 * Workers observability can aggregate latency/error rates.
 */
export const requestObservability = createMiddleware<HonoRuntimeContext>(
    async (c, next) => {
        const started = Date.now();
        const requestId = c.req.header("x-request-id") ?? crypto.randomUUID();
        c.header("x-request-id", requestId);
        c.set("requestId", requestId);

        await next();

        console.log(
            JSON.stringify({
                type: "request",
                request_id: requestId,
                method: c.req.method,
                path: c.req.path,
                status: c.res.status,
                duration_ms: Date.now() - started,
                store_id: c.get("storeId") ?? null,
                user_id: c.get("session")?.user.id ?? null,
            })
        );
    }
);

/**
 * Records successful mutations in `audit_log`. Auth routes are skipped
 * because they handle credentials; failed requests are not audited.
 */
export const auditMutations = createMiddleware<HonoRuntimeContext>(
    async (c, next) => {
        await next();

        if (
            !MUTATING_METHODS.has(c.req.method) ||
            c.res.status >= 400 ||
            c.req.path.startsWith("/api/auth")
        ) {
            return;
        }

        const session = c.get("session");
        const apiKeyId = c.get("apiKeyId");
        const segments = c.req.path.split("/").filter(Boolean);
        const resource =
            segments[1] === "store"
                ? segments[2] ?? "store"
                : segments[1] ?? null;
        const last = segments[segments.length - 1];
        const actorType = session
            ? "user"
            : apiKeyId
              ? "api_key"
              : c.req.path.includes("/webhooks/")
                ? "webhook"
                : null;

        let storeId = c.get("storeId") ?? null;
        if (!storeId && c.req.path === "/api/stores") {
            try {
                const body = (await c.res.clone().json()) as {
                    store?: { id?: string };
                };
                storeId = body.store?.id ?? null;
            } catch {
                storeId = null;
            }
        }

        try {
            await recordAuditLog(getDb(), {
                storeId,
                actorId: session?.user.id ?? apiKeyId ?? null,
                actorType,
                method: c.req.method,
                path: c.req.path,
                resource,
                resourceId: last && last !== resource ? last : null,
                statusCode: c.res.status,
                requestId: c.get("requestId") ?? null,
                ip:
                    c.req.header("cf-connecting-ip") ??
                    c.req.header("x-forwarded-for") ??
                    null,
                userAgent: c.req.header("user-agent") ?? null,
            });
        } catch (error) {
            console.error("Failed to write audit log", error);
        }
    }
);
