import { getDb } from "@/server/db";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { recordAuditLog } from "@edgecart/commerce";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { routePath } from "hono/route";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Requests whose route handler wrote its own domain audit row. The generic
 * mutation audit middleware skips these so a single request never produces a
 * second generic row alongside the richer route-level row.
 */
const explicitlyAuditedRequests = new WeakSet<object>();

/** Marks a request as explicitly audited after its route-level audit write succeeds. */
export function markRequestAudited(c: Context<HonoRuntimeContext>): void {
    explicitlyAuditedRequests.add(c);
}

interface AuditResource {
    resource: string | null;
    resourceId: string | null;
}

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
                requestId: requestId,
                method: c.req.method,
                path: c.req.path,
                status: c.res.status,
                durationMs: Date.now() - started,
                store_id: c.get("storeId") ?? null,
                user_id: c.get("session")?.user.id ?? null,
            })
        );
    }
);

function pathSegments(path: string): string[] {
    return path.split("/").filter(Boolean);
}

/**
 * Resolve the audited resource from the matched route pattern rather than raw
 * path slicing. The first static segment (after an optional `store` prefix)
 * is the resource, and a `:id` param in the same route identifies the row.
 * Unmatched requests (the router fell back to `*`) have no resource.
 */
function deriveAuditResource(
    c: Context<HonoRuntimeContext>
): AuditResource | null {
    const routeSegments = pathSegments(routePath(c, -1));
    if (routeSegments.length === 0 || routeSegments.includes("*")) {
        return null;
    }

    const prefixLength = routeSegments[0] === "api" ? 1 : 0;
    const segments = routeSegments.slice(prefixLength);
    const requestSegments = pathSegments(c.req.path).slice(prefixLength);
    const storefront = segments[0] === "store";
    const resourceIndex = storefront ? 1 : 0;
    const resourceSegment = segments[resourceIndex];

    if (!resourceSegment && !storefront) {
        return { resource: null, resourceId: null };
    }

    const resource = resourceSegment?.startsWith(":")
        ? resourceSegment.slice(1)
        : resourceSegment ?? "store";
    const idIndex = segments.findIndex(
        (segment, index) =>
            index > resourceIndex &&
            segment.startsWith(":") &&
            segment.length > 1
    );
    const rawId = idIndex === -1 ? undefined : requestSegments[idIndex];
    let resourceId: string | null = rawId ?? null;
    if (rawId !== undefined) {
        try {
            resourceId = decodeURIComponent(rawId);
        } catch {
            resourceId = rawId;
        }
    }

    return {
        resource,
        resourceId,
    };
}

/**
 * Records mutations in `audit_log`, including requests that ended in a 4xx or
 * 5xx response. Auth routes are skipped because they handle credentials, and
 * unmatched routes are ignored because they have no resource to audit.
 */
export const auditMutations = createMiddleware<HonoRuntimeContext>(
    async (c, next) => {
        await next();

        if (explicitlyAuditedRequests.has(c)) {
            return;
        }

        if (
            !MUTATING_METHODS.has(c.req.method) ||
            c.req.path.startsWith("/api/auth")
        ) {
            return;
        }

        const derived = deriveAuditResource(c);
        if (!derived) {
            return;
        }

        const session = c.get("session");
        const apiKeyId = c.get("apiKeyId");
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

        let started = false;
        const writeAudit = async () => {
            if (started) {
                return;
            }
            started = true;

            try {
                await recordAuditLog(getDb(), {
                    storeId,
                    actorId: session?.user.id ?? apiKeyId ?? null,
                    actorType,
                    method: c.req.method,
                    path: c.req.path,
                    resource: derived.resource,
                    resourceId: derived.resourceId,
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
        };

        // `executionCtx` throws when the app runs outside a Worker (e.g.
        // `app.request()`), so fall back to awaiting the insert.
        try {
            c.executionCtx.waitUntil(writeAudit());
        } catch {
            await writeAudit();
        }
    }
);
