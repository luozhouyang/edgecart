import {
    CommerceError,
} from "@edgecart/commerce";
import {
    PLUGIN_STOREFRONT_SLOTS,
    parseStorefrontConfig,
    type Block,
    type PluginStorefrontSlot,
} from "@edgecart/plugin-blocks";
import type { PluginSettingsValue } from "@edgecart/plugin-sdk";
import {
    getActivePluginInstallationsForStore,
    isDeniedHostname,
} from "@edgecart/plugin-runtime";
import { pluginKernel } from "@/server/bindings";
import { readJsonObject } from "@/server/http";
import { requirePublishableKey } from "@/server/middlewares/publishable-key";
import type { HonoRuntimeContext } from "@/types/hono-runtime";
import {
    capPluginUiResponse,
    findPluginFormBlock,
    MAX_PLUGIN_FORM_BYTES,
    preparePluginBlocks,
    readStorefrontActionOutcome,
    validatePluginFormValues,
    type StorefrontPluginUi,
} from "@/lib/storefront/plugin-ui";
import { Hono } from "hono";

const router = new Hono<HonoRuntimeContext>();

interface PluginFormSubmissionRequest {
    values?: PluginSettingsValue;
}

/**
 * Storefront plugin UI. Public data only: the route is authenticated by a
 * publishable key and returns manifest-declared blocks for host-owned slots.
 */
router.get(
    "/store/plugins/ui",
    requirePublishableKey,
    async (c) => {
        const slotQuery = c.req.query("slot");
        if (
            slotQuery !== undefined &&
            !(PLUGIN_STOREFRONT_SLOTS as readonly string[]).includes(slotQuery)
        ) {
            throw new CommerceError(
                "invalid_data",
                "Unknown storefront slot"
            );
        }

        const storeId = c.get("storeId")!;
        const installations = await getActivePluginInstallationsForStore(
            c.get("db"),
            storeId
        );
        const assetsOrigin = c.env?.PLUGIN_ASSETS_ORIGIN;
        const entries: StorefrontPluginUi[] = [];

        for (const installation of installations) {
            // Rendering UI is a distinct consent: a plugin that only
            // proposes discounts must not inject blocks or frames.
            if (
                !installation.installation.grantedCapabilities.includes(
                    "storefront:ui"
                )
            ) {
                continue;
            }
            const rawStorefront = installation.manifest.storefront;
            // A plugin opts into the storefront by declaring `slots`; a
            // manifest with only admin UI (or none) is not rendered here.
            if (
                rawStorefront === undefined ||
                rawStorefront.slots === undefined ||
                rawStorefront.slots === null
            ) {
                continue;
            }

            let config;
            try {
                config = parseStorefrontConfig(rawStorefront, {
                    allowedHosts: installation.manifest.allowedHosts ?? [],
                    unlimitedHosts:
                        installation.installation.grantedCapabilities.includes(
                            "network:request:unrestricted"
                        ),
                    isHostDenied: isDeniedHostname,
                });
            } catch (error) {
                // One invalid manifest must not fail the whole storefront.
                console.error(
                    `Skipping storefront UI for ${installation.installation.id}`,
                    error
                );
                continue;
            }

            const slots: Partial<
                Record<PluginStorefrontSlot, Block[]>
            > = {};
            for (const [slot, blocks] of Object.entries(config.slots)) {
                if (slotQuery !== undefined && slot !== slotQuery) {
                    continue;
                }
                if (!blocks || blocks.length === 0) continue;
                slots[slot as PluginStorefrontSlot] = preparePluginBlocks(
                    blocks,
                    assetsOrigin
                );
            }
            if (Object.keys(slots).length === 0) continue;

            entries.push({
                install_id: installation.installation.id,
                plugin_id: installation.installation.pluginId,
                version: installation.installation.version,
                slots,
            });
        }

        // Per-store content; shared caches must not key this on the URL and
        // hand one store's plugin UI to another store's publishable key.
        c.header("Cache-Control", "private, max-age=30");
        c.header("Vary", "x-publishable-api-key");
        return c.json(capPluginUiResponse(entries));
    }
);

/**
 * Submits one declared storefront form to its owning plugin. Values are
 * validated against the manifest before the plugin sees them, and only a
 * bounded, plugin-authored rejection message is surfaced to the buyer.
 */
router.post(
    "/store/plugins/forms/:installId/:formId",
    requirePublishableKey,
    async (c) => {
        const body = await readJsonObject<PluginFormSubmissionRequest>(
            c,
            MAX_PLUGIN_FORM_BYTES * 2
        );
        if (
            body.values === undefined ||
            typeof body.values !== "object" ||
            body.values === null ||
            Array.isArray(body.values)
        ) {
            throw new CommerceError(
                "invalid_data",
                "values must be an object"
            );
        }

        const storeId = c.get("storeId")!;
        const installId = c.req.param("installId");
        const formId = c.req.param("formId");

        const installations = await getActivePluginInstallationsForStore(
            c.get("db"),
            storeId
        );
        const installation = installations.find(
            (candidate) => candidate.installation.id === installId
        );
        if (!installation) {
            throw new CommerceError(
                "not_found",
                "Plugin installation not found"
            );
        }
        if (
            !installation.installation.grantedCapabilities.includes(
                "storefront:ui"
            )
        ) {
            throw new CommerceError("not_found", "Plugin form not found");
        }

        let config;
        try {
            config = parseStorefrontConfig(
                installation.manifest.storefront,
                {
                    allowedHosts:
                        installation.manifest.allowedHosts ?? [],
                    unlimitedHosts:
                        installation.installation.grantedCapabilities.includes(
                            "network:request:unrestricted"
                        ),
                    isHostDenied: isDeniedHostname,
                }
            );
        } catch {
            // A malformed manifest is indistinguishable from a missing form
            // as far as the buyer is concerned.
            throw new CommerceError(
                "not_found",
                "Plugin form not found"
            );
        }

        const form = findPluginFormBlock(config.slots, formId);
        if (!form) {
            throw new CommerceError("not_found", "Plugin form not found");
        }

        const validation = validatePluginFormValues(
            form.fields,
            body.values
        );
        if (!validation.ok) {
            throw new CommerceError(
                "invalid_data",
                validation.errors.slice(0, 5).join("; "),
                "plugin_form_invalid"
            );
        }

        const kernel = pluginKernel(c.env);
        if (!kernel) {
            throw new CommerceError(
                "not_allowed",
                "Plugin kernel is not configured"
            );
        }

        const customerId = c.get("customerId");
        let result: Awaited<
            ReturnType<Env["PLUGIN_KERNEL"]["invokeStorefrontAction"]>
        >;
        try {
            result = await kernel.invokeStorefrontAction({
                storeId,
                installId,
                payload: {
                    form_id: formId,
                    values: validation.values,
                },
                context: {
                    requestId: c.get("requestId") ?? crypto.randomUUID(),
                    actor: {
                        type: "customer",
                        ...(customerId ? { id: customerId } : {}),
                    },
                },
            });
        } catch (error) {
            // Kernel/runner failures may contain plugin internals; log them
            // but never echo them to the storefront.
            console.error("Plugin form invocation failed", error);
            throw new CommerceError(
                "invalid_data",
                "Plugin form submission failed",
                "plugin_form_failed"
            );
        }

        if (result.status === "unavailable") {
            throw new CommerceError(
                "not_found",
                "Plugin form is not available"
            );
        }
        if (result.status === "failed") {
            throw new CommerceError(
                "invalid_data",
                "Plugin form submission failed",
                "plugin_form_failed"
            );
        }

        const outcome = readStorefrontActionOutcome(result.valueJson);
        if (outcome.status === "rejected") {
            throw new CommerceError(
                "invalid_data",
                outcome.message,
                "plugin_form_rejected"
            );
        }
        return c.json({ result: outcome.value ?? null });
    }
);

export { router };
