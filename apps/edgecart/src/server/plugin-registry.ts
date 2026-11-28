import {
    CommerceError,
    pluginPublisherKey,
    pluginUsage,
    toPluginUsageDTO,
    type CommerceDatabase,
    type PluginPublisherKeyDTO,
    type PluginUsageDTO,
} from "@edgecart/commerce";
import {
    approvePluginRelease,
    createPluginPublisher,
    createPluginPublisherKey,
    listPluginPublishers,
    listRegistryReleases,
    reinstatePluginRelease,
    rejectPluginRelease,
    revokePluginPublisherKey,
    suspendPluginPublisher,
    yankPluginRelease,
} from "@edgecart/plugin-registry";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import { readTextLimited } from "@/server/http";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";

/**
 * Registry operations are platform-level, but a self-hosted EdgeCart
 * deployment intentionally treats store admins as registry operators. Every
 * route is therefore session-gated and scoped to an admin membership in the
 * current store. A future public, multi-publisher registry needs a separate
 * platform role; that is explicitly out of scope for this private registry.
 */

const router = new Hono<HonoRuntimeContext>();

// Publisher records, one-time raw keys and registry state are never cacheable.
// Scope the middleware to this router's paths; a bare "*" would also run for
// sibling /api routes mounted after it.
router.use("/plugin-registry", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
});
router.use("/plugin-registry/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
});

const MAX_BODY_BYTES = 64 * 1024;
const NAME_MAX = 100;
const EMAIL_MAX = 320;
const HOMEPAGE_MAX = 500;
const PUBLIC_KEY_MAX = 200;
const NOTE_MAX = 1_000;
const RELEASE_ID_MAX = 128;
const TRUST_HASH_MAX = 64;
const MAX_GRANTED_CAPABILITIES = 50;
const CAPABILITY_MAX = 64;

function kernel(c: {
    env: CloudflareEnv;
}): PluginKernelBinding {
    if (!c.env.PLUGIN_KERNEL) {
        throw new CommerceError(
            "not_allowed",
            "Plugin kernel is not configured"
        );
    }
    return c.env.PLUGIN_KERNEL;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads a JSON object with a hard byte cap and an allow-list of fields. An
 * empty body is accepted for note-only review actions.
 */
async function readBody(
    c: Context<HonoRuntimeContext>,
    allowed: readonly string[]
): Promise<Record<string, unknown>> {
    // Streaming cap: a chunked request has no reliable Content-Length.
    const text = await readTextLimited(c, MAX_BODY_BYTES);
    if (text.trim().length === 0) return {};

    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new CommerceError(
            "invalid_data",
            "Request body must be valid JSON"
        );
    }
    if (!isRecord(parsed)) {
        throw new CommerceError(
            "invalid_data",
            "Request body must be an object"
        );
    }
    for (const key of Object.keys(parsed)) {
        if (!allowed.includes(key)) {
            throw new CommerceError(
                "invalid_data",
                `Unknown request field: ${key}`
            );
        }
    }
    return parsed;
}

function requiredString(
    body: Record<string, unknown>,
    field: string,
    maxLength: number
): string {
    const value = body[field];
    if (typeof value !== "string" || value.trim().length === 0) {
        throw new CommerceError(
            "invalid_data",
            `${field} must be a non-empty string`
        );
    }
    const trimmed = value.trim();
    if (trimmed.length > maxLength) {
        throw new CommerceError(
            "invalid_data",
            `${field} must be at most ${maxLength} characters`
        );
    }
    return trimmed;
}

function optionalString(
    body: Record<string, unknown>,
    field: string,
    maxLength: number
): string | null {
    const value = body[field];
    if (value === undefined || value === null || value === "") return null;
    if (typeof value !== "string") {
        throw new CommerceError("invalid_data", `${field} must be a string`);
    }
    if (value.length > maxLength) {
        throw new CommerceError(
            "invalid_data",
            `${field} must be at most ${maxLength} characters`
        );
    }
    return value.length === 0 ? null : value;
}

function stringArrayField(
    body: Record<string, unknown>,
    field: string
): string[] {
    const value = body[field];
    if (
        !Array.isArray(value) ||
        value.some((entry) => typeof entry !== "string")
    ) {
        throw new CommerceError(
            "invalid_data",
            `${field} must be an array of strings`
        );
    }
    if (value.length > MAX_GRANTED_CAPABILITIES) {
        throw new CommerceError(
            "invalid_data",
            `${field} must have at most ${MAX_GRANTED_CAPABILITIES} entries`
        );
    }
    for (const entry of value as string[]) {
        if (entry.length === 0 || entry.length > CAPABILITY_MAX) {
            throw new CommerceError(
                "invalid_data",
                `${field} entries must be 1-${CAPABILITY_MAX} characters`
            );
        }
    }
    return value as string[];
}

function integerQuery(
    raw: string | undefined,
    fallback: number,
    minimum: number,
    maximum: number
): number {
    if (raw === undefined || raw === "") return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < minimum) {
        throw new CommerceError(
            "invalid_data",
            `Query value must be an integer >= ${minimum}`
        );
    }
    return Math.min(value, maximum);
}

function currentPeriod(): string {
    return new Date().toISOString().slice(0, 7);
}

router.get(
    "/plugin-registry/publishers",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const db = c.get("db");
        const publishers = await listPluginPublishers(db);
        // Never select key_hash for an admin listing; only the display prefix
        // and usage metadata leave the database.
        const keyRows = await db
            .select({
                id: pluginPublisherKey.id,
                publisherId: pluginPublisherKey.publisherId,
                name: pluginPublisherKey.name,
                prefix: pluginPublisherKey.prefix,
                createdAt: pluginPublisherKey.createdAt,
                lastUsedAt: pluginPublisherKey.lastUsedAt,
                revokedAt: pluginPublisherKey.revokedAt,
            })
            .from(pluginPublisherKey)
            .where(isNull(pluginPublisherKey.revokedAt));
        const keysByPublisher = new Map<string, PluginPublisherKeyDTO[]>();
        for (const row of keyRows) {
            const dto: PluginPublisherKeyDTO = {
                id: row.id,
                publisher_id: row.publisherId,
                name: row.name,
                prefix: row.prefix,
                created_at: row.createdAt.toISOString(),
                last_used_at: row.lastUsedAt
                    ? row.lastUsedAt.toISOString()
                    : null,
                revoked_at: row.revokedAt
                    ? row.revokedAt.toISOString()
                    : null,
            };
            const list = keysByPublisher.get(dto.publisher_id) ?? [];
            list.push(dto);
            keysByPublisher.set(dto.publisher_id, list);
        }
        return c.json({
            publishers: publishers.map((publisher) => ({
                ...publisher,
                keys: keysByPublisher.get(publisher.id) ?? [],
            })),
        });
    }
);

router.post(
    "/plugin-registry/publishers",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readBody(c, [
            "name",
            "email",
            "homepage",
            "public_key",
        ]);
        const publisher = await createPluginPublisher(c.get("db"), {
            name: requiredString(body, "name", NAME_MAX),
            email: optionalString(body, "email", EMAIL_MAX),
            homepage: optionalString(body, "homepage", HOMEPAGE_MAX),
            publicKey: requiredString(body, "public_key", PUBLIC_KEY_MAX),
        });
        return c.json({ publisher }, 201);
    }
);

router.post(
    "/plugin-registry/publishers/:id/keys",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readBody(c, ["name"]);
        const created = await createPluginPublisherKey(
            c.get("db"),
            c.req.param("id"),
            requiredString(body, "name", NAME_MAX)
        );
        // One-time raw key: do not cache and do not let the generic
        // idempotency middleware persist it in a response body.
        c.header("Cache-Control", "no-store");
        return c.json(
            { key: created.key, publisher_key: created.publisherKey },
            201
        );
    }
);

router.delete(
    "/plugin-registry/publishers/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const publisher = await suspendPluginPublisher(
            c.get("db"),
            c.req.param("id")
        );
        return c.json({ publisher });
    }
);

router.delete(
    "/plugin-registry/publishers/:id/keys/:keyId",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const publisherKey = await revokePluginPublisherKey(
            c.get("db"),
            c.req.param("id"),
            c.req.param("keyId")
        );
        return c.json({ publisher_key: publisherKey });
    }
);

router.get(
    "/plugin-registry/releases",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const page = await listRegistryReleases(c.get("db"), {
            reviewStatus: c.req.query("review_status"),
            pluginId: c.req.query("plugin_id"),
            limit: integerQuery(c.req.query("limit"), 50, 1, 100),
            offset: integerQuery(c.req.query("offset"), 0, 0, 1_000_000),
        });
        return c.json(page);
    }
);

router.post(
    "/plugin-registry/releases/:id/approve",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readBody(c, ["note"]);
        const decision = await approvePluginRelease(
            c.get("db"),
            c.req.param("id"),
            {
                reviewerId: c.get("session")?.user.id,
                note: optionalString(body, "note", NOTE_MAX),
            }
        );
        return c.json(decision);
    }
);

router.post(
    "/plugin-registry/releases/:id/reject",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readBody(c, ["note"]);
        const decision = await rejectPluginRelease(
            c.get("db"),
            c.req.param("id"),
            {
                reviewerId: c.get("session")?.user.id,
                note: optionalString(body, "note", NOTE_MAX),
            }
        );
        return c.json(decision);
    }
);

router.post(
    "/plugin-registry/releases/:id/yank",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const release = await yankPluginRelease(
            c.get("db"),
            c.req.param("id")
        );
        return c.json({ release });
    }
);

router.post(
    "/plugin-registry/releases/:id/reinstate",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const release = await reinstatePluginRelease(
            c.get("db"),
            c.req.param("id")
        );
        return c.json({ release });
    }
);

router.post(
    "/plugin-registry/installs/:installId/upgrade",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readBody(c, [
            "release_id",
            "trust_hash",
            "granted_capabilities",
        ]);
        const installation = await kernel(c).upgradeInstall({
            storeId: c.get("storeId")!,
            installId: c.req.param("installId"),
            releaseId: requiredString(
                body,
                "release_id",
                RELEASE_ID_MAX
            ),
            trustHash: requiredString(body, "trust_hash", TRUST_HASH_MAX),
            grantedCapabilities: stringArrayField(
                body,
                "granted_capabilities"
            ),
            actorId: c.get("session")?.user.id,
        });
        return c.json({ plugin_installation: installation });
    }
);

router.get(
    "/plugin-registry/usage",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const rawPeriod = c.req.query("period");
        const period = rawPeriod ?? currentPeriod();
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
            throw new CommerceError(
                "invalid_data",
                "period must look like YYYY-MM"
            );
        }
        const db: CommerceDatabase = c.get("db");
        const rows = await db
            .select()
            .from(pluginUsage)
            .where(
                and(
                    eq(pluginUsage.storeId, c.get("storeId")!),
                    eq(pluginUsage.period, period)
                )
            );
        return c.json({
            period,
            usage: rows.map(toPluginUsageDTO) as PluginUsageDTO[],
        });
    }
);

export { router };
