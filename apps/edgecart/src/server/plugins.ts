import {
    CommerceError,
    type PluginInstallationDTO,
    type PluginInvocationDTO,
    type PluginReleaseDTO,
} from "@edgecart/commerce";
import { readJsonLimited } from "@/server/http";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.use("/plugins", async (c, next) => {
    await next();
    // Settings are write-only and the catalog contains consent material.
    c.header("Cache-Control", "no-store");
});
router.use("/plugins/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
});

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

function stringField(
    body: Record<string, unknown>,
    field: string
): string {
    const value = body[field];
    if (typeof value !== "string" || value.length === 0) {
        throw new CommerceError(
            "invalid_data",
            `${field} must be a non-empty string`
        );
    }
    return value;
}

function stringArrayField(
    body: Record<string, unknown>,
    field: string
): string[] {
    const value = body[field];
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
        throw new CommerceError(
            "invalid_data",
            `${field} must be an array of strings`
        );
    }
    return value as string[];
}

router.get(
    "/plugins",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const storeId = c.get("storeId")!;
        const [releases, installations] = await Promise.all([
            kernel(c).listReleases(),
            kernel(c).listInstalls(storeId),
        ]);
        // The catalog is a bounded, recent-releases list. An installation can
        // point at an older release that is not in that window; fetch those
        // explicitly so the console and settings forms never lose their
        // manifest.
        const known = new Set(releases.map((release) => release.id));
        const missing = [
            ...new Set(
                installations
                    .map((installation) => installation.release_id)
                    .filter((releaseId) => !known.has(releaseId))
            ),
        ];
        const fallback: PluginReleaseDTO[] = [];
        await Promise.all(
            missing.map(async (releaseId) => {
                try {
                    fallback.push(await kernel(c).getRelease(releaseId));
                } catch {
                    // A release row that cannot be read is already visible as
                    // an installation problem; do not fail the whole catalog.
                }
            })
        );
        return c.json({
            plugin_releases: [...releases, ...fallback] as PluginReleaseDTO[],
            plugin_installations: installations as PluginInstallationDTO[],
        });
    }
);

router.post(
    "/plugins/installs",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonLimited(c);
        if (!isRecord(body)) {
            throw new CommerceError(
                "invalid_data",
                "Request body must be an object"
            );
        }
        const storeId = c.get("storeId")!;
        const installation = await kernel(c).install({
            storeId,
            releaseId: stringField(body, "release_id"),
            trustHash: stringField(body, "trust_hash"),
            grantedCapabilities: stringArrayField(
                body,
                "granted_capabilities"
            ),
            actorId: c.get("session")?.user.id,
        });
        return c.json({ plugin_installation: installation }, 201);
    }
);

router.get(
    "/plugins/installs/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const installation = await kernel(c).getInstall(
            c.get("storeId")!,
            c.req.param("id")
        );
        return c.json({ plugin_installation: installation });
    }
);

router.post(
    "/plugins/installs/:id/enable",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const installation = await kernel(c).setEnabled(
            c.get("storeId")!,
            c.req.param("id"),
            true,
            c.get("session")?.user.id
        );
        return c.json({ plugin_installation: installation });
    }
);

router.post(
    "/plugins/installs/:id/disable",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const installation = await kernel(c).setEnabled(
            c.get("storeId")!,
            c.req.param("id"),
            false,
            c.get("session")?.user.id
        );
        return c.json({ plugin_installation: installation });
    }
);

router.patch(
    "/plugins/installs/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonLimited(c);
        if (!isRecord(body)) {
            throw new CommerceError(
                "invalid_data",
                "Request body must be an object"
            );
        }
        const settings = body.settings;
        if (
            typeof settings !== "object" ||
            settings === null ||
            Array.isArray(settings)
        ) {
            throw new CommerceError(
                "invalid_data",
                "settings must be an object"
            );
        }
        const installation = await kernel(c).updateSettings(
            c.get("storeId")!,
            c.req.param("id"),
            settings,
            c.get("session")?.user.id
        );
        return c.json({ plugin_installation: installation });
    }
);

router.delete(
    "/plugins/installs/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const installation = await kernel(c).uninstall(
            c.get("storeId")!,
            c.req.param("id"),
            c.get("session")?.user.id
        );
        return c.json({ plugin_installation: installation });
    }
);

router.get(
    "/plugins/installs/:id/invocations",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const rawLimit = Number(c.req.query("limit") ?? "50");
        const limit = Number.isInteger(rawLimit)
            ? Math.min(Math.max(rawLimit, 1), 100)
            : 50;
        const invocations = await kernel(c).listInvocations(
            c.get("storeId")!,
            c.req.param("id"),
            limit
        );
        return c.json({
            plugin_invocations: invocations as PluginInvocationDTO[],
        });
    }
);

export { router };
