import { CommerceError } from "@edgecart/commerce";
import type { MetadataValue } from "@edgecart/contract";
import type {
    PluginReleaseRpc,
    PluginSettingsRpc,
} from "@edgecart/plugin-runtime";
import { readJsonLimited } from "@/server/http";
import { pluginKernel } from "@/server/bindings";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { Hono } from "hono";
import { deleteMarketplaceUpdate } from "./marketplace/installs";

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

interface InstallPluginRequest {
    releaseId?: MetadataValue;
    trustHash?: MetadataValue;
    grantedCapabilities?: MetadataValue;
}

interface UpdatePluginSettingsRequest {
    settings?: MetadataValue;
}

function requiredString(
    value: MetadataValue | undefined,
    field: string
): string {
    if (typeof value !== "string" || value.length === 0) {
        throw new CommerceError(
            "invalid_data",
            `${field} must be a non-empty string`
        );
    }
    return value;
}

function requiredStringArray(
    value: MetadataValue | undefined,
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
    return result;
}

function requiredSettings(
    value: MetadataValue | undefined,
    field: string
): PluginSettingsRpc {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new CommerceError(
            "invalid_data",
            `${field} must be an object`
        );
    }
    const settings: PluginSettingsRpc = {};
    for (const [key, entry] of Object.entries(value)) {
        if (
            entry === null ||
            typeof entry === "string" ||
            typeof entry === "number" ||
            typeof entry === "boolean"
        ) {
            settings[key] = entry;
            continue;
        }
        throw new CommerceError(
            "invalid_data",
            `${field} values must be strings, numbers, booleans or null`
        );
    }
    return settings;
}

router.get(
    "/plugins",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const storeId = c.get("storeId")!;
        const [allReleases, installations] = await Promise.all([
            kernel(c).listReleases(),
            kernel(c).listInstalls(storeId),
        ]);
        // Marketplace releases are installed through the marketplace consent
        // flow, not the generic catalog. Installed marketplace releases still
        // appear below through the explicit installation fallback so their
        // settings and uninstall controls remain reachable.
        const releases = allReleases.filter(
            (release) => release.source !== "marketplace"
        );
        // The catalog is a bounded, recent-releases list. An installation can
        // point at an older release that is not in that window; fetch those
        // explicitly so the console and settings forms never lose their
        // manifest.
        const known = new Set(releases.map((release) => release.id));
        const missing = [
            ...new Set(
                installations
                    .map((installation) => installation.releaseId)
                    .filter((releaseId) => !known.has(releaseId))
            ),
        ];
        const fallback: PluginReleaseRpc[] = [];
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
            pluginReleases: [...releases, ...fallback],
            pluginInstallations: installations,
        });
    }
);

router.post(
    "/plugins/installs",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonLimited<InstallPluginRequest>(c);
        const storeId = c.get("storeId")!;
        const releaseId = requiredString(body.releaseId, "releaseId");
        const release = await kernel(c).getRelease(releaseId);
        if (release.source === "marketplace") {
            throw new CommerceError(
                "conflict",
                "Install marketplace releases through the marketplace flow",
                "marketplace_install_requires_marketplace"
            );
        }
        const installation = await kernel(c).install({
            storeId,
            releaseId,
            trustHash: requiredString(body.trustHash, "trustHash"),
            grantedCapabilities: requiredStringArray(
                body.grantedCapabilities,
                "grantedCapabilities"
            ),
            actorId: c.get("session")?.user.id,
        });
        return c.json({ pluginInstallation: installation }, 201);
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
        return c.json({ pluginInstallation: installation });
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
        return c.json({ pluginInstallation: installation });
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
        return c.json({ pluginInstallation: installation });
    }
);

router.patch(
    "/plugins/installs/:id",
    requireSession,
    requireStore("header", "admin"),
    async (c) => {
        const body = await readJsonLimited<UpdatePluginSettingsRequest>(c);
        const installation = await kernel(c).updateSettings(
            c.get("storeId")!,
            c.req.param("id"),
            requiredSettings(body.settings, "settings"),
            c.get("session")?.user.id
        );
        return c.json({ pluginInstallation: installation });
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
        try {
            // The plugin is already uninstalled; a bookkeeping failure must not
            // turn a successful uninstall into an error response.
            await deleteMarketplaceUpdate(
                c.get("db"),
                c.get("storeId")!,
                installation.pluginId
            );
        } catch (error) {
            console.error(
                JSON.stringify({
                    event: "marketplace.update.cleanup_failed",
                    store_id: c.get("storeId"),
                    plugin_id: installation.pluginId,
                    error:
                        error instanceof Error ? error.message : String(error),
                })
            );
        }
        return c.json({ pluginInstallation: installation });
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
            pluginInvocations: invocations,
        });
    }
);

export { router };
