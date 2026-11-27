import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    ID_PREFIX,
    errorBody,
    isUniqueViolation,
    newId,
} from "@edgecart/commerce";
import { env } from "cloudflare:workers";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type {
    ContentfulStatusCode,
    StatusCode,
} from "hono/utils/http-status";

const MUTATING_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
/** A claim older than this is considered abandoned and may be taken over. */
const IDEMPOTENCY_LOCK_MS = 60_000;
const MAX_KEY_LENGTH = 255;
/** First lookup, then one retry after losing an insert/CAS race. */
const CLAIM_ATTEMPTS = 2;

interface IdempotencyRow {
    id: string;
    store_id: string;
    key: string;
    request_path: string;
    request_method: string;
    request_hash: string | null;
    response_code: number | null;
    response_body: string | null;
    locked_at: number | null;
}

interface CompletedResponse {
    code: number;
    body: string;
}

type ClaimOutcome =
    | { kind: "claimed"; rowId: string; lockedAt: Date }
    | { kind: "replay"; response: CompletedResponse }
    | { kind: "mismatch" }
    | { kind: "in_flight" }
    | { kind: "unavailable" };

function isStoreOrAuthPath(path: string): boolean {
    return (
        path === "/api/store" ||
        path.startsWith("/api/store/") ||
        path === "/api/auth" ||
        path.startsWith("/api/auth/")
    );
}

/**
 * Store scope is resolved before routing because the key must be claimed
 * before the handler runs. Admin mutations carry `x-store-id`; the store
 * settings routes carry it in the path (`/stores/:id`). Requests without a
 * store scope (store creation) intentionally fall back to no idempotency.
 */
function resolveStoreScope(c: Context<HonoRuntimeContext>): string | null {
    const headerStoreId = c.req.header("x-store-id")?.trim();
    if (headerStoreId) {
        return headerStoreId;
    }

    const segments = c.req.path.split("/").filter(Boolean);
    if (segments[0] === "api" && segments[1] === "stores" && segments[2]) {
        try {
            return decodeURIComponent(segments[2]);
        } catch {
            return segments[2];
        }
    }

    return null;
}

function completedResponse(row: IdempotencyRow): CompletedResponse | null {
    if (row.response_code === null || row.response_body === null) {
        return null;
    }
    return { code: row.response_code, body: row.response_body };
}

async function findIdempotencyRow(
    db: D1Database,
    storeId: string,
    key: string,
    requestPath: string
): Promise<IdempotencyRow | null> {
    return db
        .prepare(
            `SELECT id, store_id, key, request_path, request_method,
                    request_hash, response_code, response_body, locked_at
             FROM idempotency_key
             WHERE store_id = ? AND key = ? AND request_path = ?
             LIMIT 1`
        )
        .bind(storeId, key, requestPath)
        .first<IdempotencyRow>();
}

async function claimIdempotencyKey(
    db: D1Database,
    scope: {
        storeId: string;
        key: string;
        method: string;
        path: string;
        /** SHA-256 of the raw body, when the body could be read. */
        requestHash: string | null;
    }
): Promise<ClaimOutcome> {
    for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
        let existing: IdempotencyRow | null;
        try {
            existing = await findIdempotencyRow(
                db,
                scope.storeId,
                scope.key,
                scope.path
            );
        } catch (error) {
            console.error("Failed to read idempotency key", error);
            return { kind: "unavailable" };
        }

        if (existing) {
            // An idempotency key identifies one operation. Reusing it with a
            // different body is a client bug; replaying the stored response
            // would silently apply the wrong operation.
            if (
                existing.request_hash &&
                scope.requestHash &&
                existing.request_hash !== scope.requestHash
            ) {
                return { kind: "mismatch" };
            }

            const completed = completedResponse(existing);
            if (completed) {
                return { kind: "replay", response: completed };
            }

            const lockedAtMs = existing.locked_at ?? 0;
            if (Date.now() - lockedAtMs < IDEMPOTENCY_LOCK_MS) {
                return { kind: "in_flight" };
            }

            // The previous claim is stale: take it over with a CAS on the
            // exact lock value so only one contender can win.
            const claimedAt = new Date();
            try {
                const claimStatement = existing.locked_at === null
                    ? db
                          .prepare(
                              `UPDATE idempotency_key
                               SET locked_at = ?, updated_at = ?
                               WHERE id = ? AND locked_at IS NULL`
                          )
                          .bind(
                              claimedAt.getTime(),
                              claimedAt.getTime(),
                              existing.id
                          )
                    : db
                          .prepare(
                              `UPDATE idempotency_key
                               SET locked_at = ?, updated_at = ?
                               WHERE id = ? AND locked_at = ?`
                          )
                          .bind(
                              claimedAt.getTime(),
                              claimedAt.getTime(),
                              existing.id,
                              existing.locked_at
                          );
                const result = await claimStatement.run();

                if (result.meta.changes === 1) {
                    return {
                        kind: "claimed",
                        rowId: existing.id,
                        lockedAt: claimedAt,
                    };
                }
            } catch (error) {
                console.error("Failed to claim idempotency key", error);
                return { kind: "unavailable" };
            }

            // Losing the CAS means another request claimed or completed it;
            // re-read so a completed response can still be replayed.
            continue;
        }

        const id = newId(ID_PREFIX.idempotencyKey);
        const claimedAt = new Date();
        try {
            await db
                .prepare(
                    `INSERT INTO idempotency_key
                        (id, store_id, key, request_path, request_method,
                         request_hash, locked_at, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
                )
                .bind(
                    id,
                    scope.storeId,
                    scope.key,
                    scope.path,
                    scope.method,
                    scope.requestHash,
                    claimedAt.getTime(),
                    claimedAt.getTime(),
                    claimedAt.getTime()
                )
                .run();
            return { kind: "claimed", rowId: id, lockedAt: claimedAt };
        } catch (error) {
            if (!isUniqueViolation(error)) {
                // Fail open: the mutation must still be attempted when the
                // idempotency store itself is unavailable.
                console.error("Failed to insert idempotency key", error);
                return { kind: "unavailable" };
            }
            // Another request inserted first; re-read below.
        }
    }

    // A concurrent request provably holds (or just completed) the key.
    return { kind: "in_flight" };
}

async function releaseClaim(
    db: D1Database,
    claim: { rowId: string; lockedAt: Date }
): Promise<void> {
    try {
        await db
            .prepare(
                `DELETE FROM idempotency_key
                 WHERE id = ? AND locked_at = ?`
            )
            .bind(claim.rowId, claim.lockedAt.getTime())
            .run();
    } catch (error) {
        console.error("Failed to release idempotency claim", error);
    }
}

async function persistResponse(
    c: Context<HonoRuntimeContext>,
    db: D1Database,
    claim: { rowId: string; lockedAt: Date }
): Promise<void> {
    let body: string;
    try {
        body = await c.res.clone().text();
    } catch (error) {
        console.error("Failed to read idempotent response body", error);
        await releaseClaim(db, claim);
        return;
    }

    if (c.res.status >= 500) {
        // Server errors are not deterministic; allow a retry with the same
        // key instead of replaying the failure forever.
        await releaseClaim(db, claim);
        return;
    }

    if (
        c.res.headers
            .get("cache-control")
            ?.toLowerCase()
            .includes("no-store")
    ) {
        // The response may contain a one-time secret (a publisher API key) or
        // other no-store data; persisting it would defeat the key's hashed
        // storage and keep the secret beyond the request.
        await releaseClaim(db, claim);
        return;
    }

    try {
        const result = await db
            .prepare(
                `UPDATE idempotency_key
                 SET response_code = ?, response_body = ?, locked_at = NULL,
                     updated_at = ?
                 WHERE id = ? AND locked_at = ?`
            )
            .bind(
                c.res.status,
                body,
                Date.now(),
                claim.rowId,
                claim.lockedAt.getTime()
            )
            .run();

        if (result.meta.changes !== 1) {
            console.error(
                "Idempotency claim was lost before the response was persisted"
            );
        }
    } catch (error) {
        console.error("Failed to persist idempotent response", error);
        await releaseClaim(db, claim);
    }
}

function replayResponse(
    c: Context<HonoRuntimeContext>,
    response: CompletedResponse
): Response {
    if (response.body === "") {
        // 204/205/304 responses must not carry a body.
        return c.body(null, response.code as StatusCode);
    }

    return c.body(response.body, response.code as ContentfulStatusCode, {
        "content-type": "application/json",
    });
}

async function hashRequestBody(
    c: Context<HonoRuntimeContext>
): Promise<string | null> {
    try {
        const raw = await c.req.raw.clone().text();
        if (!raw) {
            return null;
        }
        const digest = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(raw)
        );
        return Array.from(new Uint8Array(digest))
            .map((byte) => byte.toString(16).padStart(2, "0"))
            .join("");
    } catch (error) {
        // Hashing is a safety check, not a gate: an unreadable body still
        // gets normal idempotency behavior.
        console.error("Failed to hash idempotent request body", error);
        return null;
    }
}

/**
 * Generic Idempotency-Key handling for admin mutations. Checkout
 * (`/store/*`) already implements its own key handling and is left alone.
 *
 * The key is scoped by store + method + exact path, so the same client key
 * cannot collide across stores, methods or resources. Completed requests are
 * replayed with the stored status/body; concurrent duplicates receive 409
 * while a claim (60s lease) is in flight. Store failures fail open.
 */
export const idempotentAdminMutations = createMiddleware<HonoRuntimeContext>(
    async (c, next) => {
        const method = c.req.method;
        if (!MUTATING_METHODS.has(method) || isStoreOrAuthPath(c.req.path)) {
            await next();
            return;
        }

        const rawKey = c.req.header("idempotency-key")?.trim();
        if (!rawKey) {
            await next();
            return;
        }

        if (rawKey.length > MAX_KEY_LENGTH) {
            return c.json(
                errorBody(
                    "invalid_data",
                    `Idempotency-Key must be at most ${MAX_KEY_LENGTH} characters`
                ),
                400
            );
        }

        const storeId = resolveStoreScope(c);
        if (!storeId) {
            await next();
            return;
        }

        const db = env.DB;
        const requestHash = await hashRequestBody(c);
        const outcome = await claimIdempotencyKey(db, {
            storeId,
            // Method is part of the unique scope without a schema change.
            key: `${method}:${rawKey}`,
            method,
            path: c.req.path,
            requestHash,
        });

        if (outcome.kind === "replay") {
            return replayResponse(c, outcome.response);
        }

        if (outcome.kind === "mismatch") {
            return c.json(
                errorBody(
                    "invalid_data",
                    "Idempotency-Key was reused with a different request body",
                    "idempotency_key_reuse"
                ),
                422
            );
        }

        if (outcome.kind === "in_flight") {
            return c.json(
                errorBody(
                    "conflict",
                    "A request with this Idempotency-Key is already in progress",
                    "idempotency_key_conflict"
                ),
                409
            );
        }

        if (outcome.kind === "unavailable") {
            await next();
            return;
        }

        try {
            await next();
        } catch (error) {
            // Never leave the key locked when the request never completed.
            await releaseClaim(db, outcome);
            throw error;
        }

        // The claim is scoped by the unverified `x-store-id` so it can be
        // taken before routing. If the downstream auth/store middleware did
        // not resolve the same store, release the key instead of caching a
        // cross-store (e.g. 401/404) response for it.
        if (c.get("storeId") !== storeId) {
            await releaseClaim(db, outcome);
            return;
        }

        await persistResponse(c, db, outcome);
    }
);
