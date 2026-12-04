import { CommerceError, pluginPublisherKey, pluginUsage, toPluginUsageDTO, type CommerceDatabase } from "@edgecart/commerce";
import type { PluginPublisherKeyDTO } from "@edgecart/contract";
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
import type { PluginInstallationRpc } from "@edgecart/plugin-runtime";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import { requirePlatformAdmin } from "@/server/middlewares/platform-admin";
import { pluginKernel } from "@/server/bindings";
import { readTextLimited } from "@/server/http";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import type { Context } from "hono";

/**
 * Registry administration (publishers, review, yank/reinstate) is
 * platform-level and gated by `PLATFORM_ADMIN_EMAILS`. Store-scoped actions
 * (install, upgrade, settings, usage) stay with the store's own admin, matching
 * the `/plugins` routes; the platform allow-list is not a second store role.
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

interface CreatePublisherRequest {
    name?: string;
    email?: string | null;
    homepage?: string | null;
    public_key?: string;
}

interface CreatePublisherKeyRequest {
    name?: string;
}

interface ReviewReleaseRequest {
    note?: string | null;
}

interface UpgradeInstallRequest {
    release_id?: string;
    trust_hash?: string;
    granted_capabilities?: string[];
}

function kernel(c: {
    env: Env;
}): Env["PLUGIN_KERNEL"] {
    const binding = pluginKernel(c.env);
    if (!binding) {
        throw new CommerceError(
            "not_allowed",
            "Plugin kernel is not configured"
        );
    }
    return binding;
}

/**
 * Reads a JSON object with a hard byte cap and an allow-list of fields. An
 * empty body is accepted for note-only review actions.
 */
async function readBody<T extends object>(
    c: Context<HonoRuntimeContext>,
    allowed: readonly (keyof T & string)[]
): Promise<Partial<T>> {
    // Streaming cap: a chunked request has no reliable Content-Length.
    const text = await readTextLimited(c, MAX_BODY_BYTES);
    if (text.trim().length === 0) return {};

    let parsed: Partial<T>;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new CommerceError(
            "invalid_data",
            "Request body must be valid JSON"
        );
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new CommerceError(
            "invalid_data",
            "Request body must be an object"
        );
    }
    const allowedFields = new Set<string>(allowed);
    for (const key of Object.keys(parsed)) {
        if (!allowedFields.has(key)) {
            throw new CommerceError(
                "invalid_data",
                `Unknown request field: ${key}`
            );
        }
    }
    return parsed;
}

function requiredString(
    value: string | undefined,
    field: string,
    maxLength: number
): string {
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
    value: string | null | undefined,
    field: string,
    maxLength: number
): string | null {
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
    value: string[] | undefined,
    field: string
): string[] {
    if (!Array.isArray(value)) {
        throw new CommerceError(
            "invalid_data",
            `${field} must be an array of strings`
        );
    }
    const result: string[] = [];
    for (const entry of value) {
        if (typeof entry !== "string") {
            throw new CommerceError(
                "invalid_data",
                `${field} must be an array of strings`
            );
        }
        result.push(entry);
    }
    if (result.length > MAX_GRANTED_CAPABILITIES) {
        throw new CommerceError(
            "invalid_data",
            `${field} must have at most ${MAX_GRANTED_CAPABILITIES} entries`
        );
    }
    for (const entry of result) {
        if (entry.length === 0 || entry.length > CAPABILITY_MAX) {
            throw new CommerceError(
                "invalid_data",
                `${field} entries must be 1-${CAPABILITY_MAX} characters`
            );
        }
    }
    return result;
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
    requirePlatformAdmin,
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
    requirePlatformAdmin,
    async (c) => {
        const body = await readBody<CreatePublisherRequest>(c, [
            "name",
            "email",
            "homepage",
            "public_key",
        ]);
        const publisher = await createPluginPublisher(c.get("db"), {
            name: requiredString(body.name, "name", NAME_MAX),
            email: optionalString(body.email, "email", EMAIL_MAX),
            homepage: optionalString(body.homepage, "homepage", HOMEPAGE_MAX),
            publicKey: requiredString(
                body.public_key,
                "public_key",
                PUBLIC_KEY_MAX
            ),
        });
        return c.json({ publisher }, 201);
    }
);

router.post(
    "/plugin-registry/publishers/:id/keys",
    requireSession,
    requirePlatformAdmin,
    async (c) => {
        const body = await readBody<CreatePublisherKeyRequest>(c, ["name"]);
        const created = await createPluginPublisherKey(
            c.get("db"),
            c.req.param("id"),
            requiredString(body.name, "name", NAME_MAX)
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
    requirePlatformAdmin,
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
    requirePlatformAdmin,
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
    requirePlatformAdmin,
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
    requirePlatformAdmin,
    async (c) => {
        const body = await readBody<ReviewReleaseRequest>(c, ["note"]);
        const decision = await approvePluginRelease(
            c.get("db"),
            c.req.param("id"),
            {
                reviewerId: c.get("session")?.user.id,
                note: optionalString(body.note, "note", NOTE_MAX),
            }
        );
        return c.json(decision);
    }
);

router.post(
    "/plugin-registry/releases/:id/reject",
    requireSession,
    requirePlatformAdmin,
    async (c) => {
        const body = await readBody<ReviewReleaseRequest>(c, ["note"]);
        const decision = await rejectPluginRelease(
            c.get("db"),
            c.req.param("id"),
            {
                reviewerId: c.get("session")?.user.id,
                note: optionalString(body.note, "note", NOTE_MAX),
            }
        );
        return c.json(decision);
    }
);

router.post(
    "/plugin-registry/releases/:id/yank",
    requireSession,
    requirePlatformAdmin,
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
    requirePlatformAdmin,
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
        const body = await readBody<UpgradeInstallRequest>(c, [
            "release_id",
            "trust_hash",
            "granted_capabilities",
        ]);
        const installation: PluginInstallationRpc = await kernel(c).upgradeInstall({
            storeId: c.get("storeId")!,
            installId: c.req.param("installId"),
            releaseId: requiredString(
                body.release_id,
                "release_id",
                RELEASE_ID_MAX
            ),
            trustHash: requiredString(
                body.trust_hash,
                "trust_hash",
                TRUST_HASH_MAX
            ),
            grantedCapabilities: stringArrayField(
                body.granted_capabilities,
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
            usage: rows.map(toPluginUsageDTO),
        });
    }
);

export { router };
