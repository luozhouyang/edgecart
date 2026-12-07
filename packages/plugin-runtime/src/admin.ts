import { CommerceError } from "@edgecart/commerce-core";
import {
  PluginBlockError,
  parseAdminBlockResponse,
  parseAdminConfig,
  parseAdminInteraction,
  type AdminBlockResponse,
  type AdminInteraction,
} from "@edgecart/plugin-blocks";
import { isPluginHookResultObject } from "@edgecart/plugin-sdk";
import { invokePluginHook, type PluginRunner } from "./dispatch";
import { getReleaseManifest } from "./manifest-cache";
import { isDeniedHostname } from "./url-policy";
import {
  getPluginInstallationRow,
  getPluginReleaseRow,
  recordPluginAudit,
} from "./installations";

export interface InvokeAdminInteractionInput {
  db: import("@edgecart/commerce-core").CommerceDatabase;
  storeId: string;
  installId: string;
  actorId: string;
  requestId: string;
  interaction: AdminInteraction;
  runner: PluginRunner;
  tokenSecret: string;
}

function adminUnavailable(message: string, code: string): CommerceError {
  return new CommerceError("conflict", message, code);
}

/**
 * Runs one Admin console interaction in the sandbox and validates the
 * returned Block Kit response.
 *
 * The installation, release, capability and page are checked on every call:
 * disabling a plugin, yanking or marketplace-revoking a release, or changing
 * the manifest must stop the console immediately, not only at install time.
 */
export async function invokeAdminInteraction(
  input: InvokeAdminInteractionInput
): Promise<AdminBlockResponse> {
  const installation = await getPluginInstallationRow(
    input.db,
    input.storeId,
    input.installId
  );
  if (installation.status !== "active") {
    throw adminUnavailable(
      "The plugin console is not available while the plugin is disabled",
      "plugin_admin_unavailable"
    );
  }
  if (!installation.grantedCapabilities.includes("admin:ui")) {
    throw adminUnavailable(
      "The plugin does not have admin UI consent",
      "plugin_admin_unavailable"
    );
  }

  const release = await getPluginReleaseRow(input.db, installation.releaseId);
  if (
    release.yankedAt ||
    release.marketplaceRevokedAt ||
    release.reviewStatus !== "approved"
  ) {
    throw adminUnavailable(
      "The plugin console is not available for this release",
      "plugin_admin_unavailable"
    );
  }
  const manifest = getReleaseManifest(release);
  if (!manifest.hooks.includes("admin:interaction")) {
    throw adminUnavailable(
      "The plugin does not declare an admin console",
      "plugin_admin_unavailable"
    );
  }

  let pages: string[];
  try {
    pages = parseAdminConfig(manifest.admin).pages.map((page) => page.path);
  } catch (error) {
    console.error(
      `Plugin ${installation.pluginId} has an invalid admin configuration`,
      error
    );
    throw adminUnavailable(
      "The plugin's admin configuration is invalid",
      "plugin_admin_unavailable"
    );
  }
  if (pages.length === 0) {
    throw adminUnavailable(
      "The plugin does not declare admin pages",
      "plugin_admin_unavailable"
    );
  }

  let interaction: AdminInteraction;
  try {
    interaction = parseAdminInteraction(input.interaction, { pages });
  } catch (error) {
    if (error instanceof PluginBlockError) {
      throw new CommerceError("invalid_data", error.message);
    }
    throw error;
  }
  if (!pages.includes(interaction.page)) {
    throw new CommerceError("not_found", "Plugin page not found");
  }

  const result = await invokePluginHook({
    db: input.db,
    storeId: input.storeId,
    hook: "admin:interaction",
    payload: interaction,
    context: {
      requestId: input.requestId,
      actor: { type: "admin", id: input.actorId },
    },
    runner: input.runner,
    tokenSecret: input.tokenSecret,
    installId: input.installId,
  });

  const call = result.results[0];
  if (!call) {
    throw adminUnavailable(
      "The plugin console is not available",
      "plugin_admin_unavailable"
    );
  }

  await recordPluginAudit(input.db, {
    storeId: input.storeId,
    installId: input.installId,
    actorId: input.actorId,
    action:
      interaction.type === "page_load"
        ? "plugin.admin.page"
        : "plugin.admin.action",
    detail: {
      page: interaction.page,
      ...(interaction.type !== "page_load"
        ? {
            action_id: interaction.action_id,
            ...(interaction.block_id
              ? { block_id: interaction.block_id }
              : {}),
          }
        : {}),
      duration_ms: call.durationMs,
    },
  });

  if (!call.ok) {
    // The invocation table already has the internal error code; the browser
    // only needs to know that the console failed.
    throw adminUnavailable(
      "The plugin console failed to handle this request",
      "plugin_admin_failed"
    );
  }

  try {
    if (!isPluginHookResultObject(call.value)) {
      throw new PluginBlockError("response: must be an object");
    }
    return parseAdminBlockResponse(call.value, {
      pages,
      allowedHosts: manifest.allowedHosts ?? [],
      unlimitedHosts: manifest.capabilities.includes(
        "network:request:unrestricted"
      ),
      isHostDenied: isDeniedHostname,
    });
  } catch (error) {
    console.error(
      `Plugin ${installation.pluginId} returned an invalid admin response`,
      error
    );
    throw adminUnavailable(
      "The plugin returned an invalid console response",
      "plugin_admin_invalid_response"
    );
  }
}
