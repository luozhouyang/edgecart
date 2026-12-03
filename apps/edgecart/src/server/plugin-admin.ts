import { CommerceError } from "@edgecart/commerce";
import {
    PluginBlockError,
    parseAdminInteraction,
    type AdminBlockResponse,
    type AdminInteraction,
    type AdminInteractionInput,
} from "@edgecart/plugin-blocks";
import { pluginKernel } from "@/server/bindings";
import { readJsonLimited } from "@/server/http";
import { rateLimit } from "@/server/middlewares/ratelimit";
import { requireSession } from "@/server/middlewares/session";
import { requireStore } from "@/server/middlewares/store";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

router.use("/plugins/installs/:id/admin", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
});
router.use("/plugins/installs/:id/admin/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
});

function kernel(c: { env: Env }): Env["PLUGIN_KERNEL"] {
    const binding = pluginKernel(c.env);
    if (!binding) {
        throw new CommerceError(
            "not_allowed",
            "Plugin kernel is not configured"
        );
    }
    return binding;
}

function interactionFromBody(
    body: AdminInteractionInput,
    expected: "page_load" | "action"
): AdminInteraction {
    try {
        const interaction = parseAdminInteraction(body);
        if (
            expected === "page_load"
                ? interaction.type !== "page_load"
                : interaction.type === "page_load"
        ) {
            throw new CommerceError(
                "invalid_data",
                expected === "page_load"
                    ? "The console page request must be a page load"
                    : "The console action request must be a block action or form submission"
            );
        }
        return interaction;
    } catch (error) {
        if (error instanceof PluginBlockError) {
            throw new CommerceError("invalid_data", error.message);
        }
        throw error;
    }
}

router.post(
    "/plugins/installs/:id/admin/page",
    requireSession,
    requireStore("header", "admin"),
    rateLimit("strict"),
    async (c) => {
        const body = await readJsonLimited<AdminInteractionInput>(c);
        const interaction = interactionFromBody(body, "page_load");
        const responseJson = await kernel(c).invokeAdminInteraction({
            storeId: c.get("storeId")!,
            installId: c.req.param("id"),
            actorId: c.get("session")!.user.id,
            requestId: c.get("requestId") ?? crypto.randomUUID(),
            interactionJson: JSON.stringify(interaction),
        });
        const response: AdminBlockResponse = JSON.parse(responseJson);
        return c.json<{ plugin_admin: AdminBlockResponse }>({
            plugin_admin: response,
        });
    }
);

router.post(
    "/plugins/installs/:id/admin/action",
    requireSession,
    requireStore("header", "admin"),
    rateLimit("strict"),
    async (c) => {
        const body = await readJsonLimited<AdminInteractionInput>(c);
        const interaction = interactionFromBody(body, "action");
        const responseJson = await kernel(c).invokeAdminInteraction({
            storeId: c.get("storeId")!,
            installId: c.req.param("id"),
            actorId: c.get("session")!.user.id,
            requestId: c.get("requestId") ?? crypto.randomUUID(),
            interactionJson: JSON.stringify(interaction),
        });
        const response: AdminBlockResponse = JSON.parse(responseJson);
        return c.json<{ plugin_admin: AdminBlockResponse }>({
            plugin_admin: response,
        });
    }
);

export { router };
