import { WorkerEntrypoint } from "cloudflare:workers";
import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  CommerceError,
  pluginInvocation,
  toPluginInvocationDTO,
  type CommerceDatabase,
  type PluginInstallationDTO,
  type PluginInvocationDTO,
  type PluginReleaseDTO,
} from "@edgecart/commerce-core";
import type { PluginHook } from "@edgecart/plugin-sdk";
import {
  DynamicWorkerRunner,
  installPluginRelease,
  invokePluginHook,
  listPluginInstallations,
  listPluginReleases,
  publishPluginRelease,
  setPluginInstallationEnabled,
  uninstallPlugin,
  updatePluginInstallationSettings,
  getPluginInstallation,
  getPluginRelease,
  type InvocationSubject,
  type PluginBridgeEnv,
} from "@edgecart/plugin-runtime";

export { PluginHost } from "@edgecart/plugin-runtime";

export interface PluginKernelEnv extends PluginBridgeEnv {
  PLUGIN_BUNDLES: R2Bucket;
  LOADER: WorkerLoader;
  PLUGIN_COMPATIBILITY_DATE?: string;
}

interface HookInvocationInput {
  storeId: string;
  hook: PluginHook;
  payload: unknown;
  installId?: string;
  context: {
    requestId: string;
    locale?: string;
    currency?: string;
    actor?: { type: "admin" | "customer" | "system"; id?: string };
  };
  subject?: InvocationSubject;
}

const MAX_BUNDLE_BYTES = 10 * 1024 * 1024;

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function db(env: PluginKernelEnv): CommerceDatabase {
  return drizzle(env.DB) as unknown as CommerceDatabase;
}

/**
 * Plugin kernel RPC surface. It is called only through a service binding from
 * the app Worker; store authorization is enforced by the caller before it
 * reaches this entrypoint.
 */
export default class PluginKernel extends WorkerEntrypoint<PluginKernelEnv> {
  async fetch(): Promise<Response> {
    return Response.json({
      status: "ok",
      service: "edgecart-plugins",
    });
  }

  async listReleases(pluginId?: string): Promise<PluginReleaseDTO[]> {
    return await listPluginReleases(db(this.env), pluginId);
  }

  async getRelease(releaseId: string): Promise<PluginReleaseDTO> {
    return await getPluginRelease(db(this.env), releaseId);
  }

  async publishRelease(input: {
    manifest: unknown;
    bundleKey: string;
    bundleHash: string;
    signature?: string | null;
  }): Promise<PluginReleaseDTO> {
    // A release records only a bundle reference; verify the object exists and
    // matches the declared hash so a typo or tampered upload cannot become an
    // installable release.
    const object = await this.env.PLUGIN_BUNDLES.get(input.bundleKey);
    if (!object) {
      throw new CommerceError("not_found", "Plugin bundle not found");
    }
    if (object.size > MAX_BUNDLE_BYTES) {
      throw new CommerceError(
        "invalid_data",
        `Plugin bundle exceeds ${MAX_BUNDLE_BYTES} bytes`
      );
    }
    const digest = await sha256Hex(await object.arrayBuffer());
    if (digest !== input.bundleHash.toLowerCase()) {
      throw new CommerceError(
        "conflict",
        "Bundle hash does not match the uploaded object"
      );
    }
    return await publishPluginRelease({
      db: db(this.env),
      manifest: input.manifest,
      bundleKey: input.bundleKey,
      bundleHash: input.bundleHash,
      signature: input.signature ?? null,
    });
  }

  async listInstalls(storeId: string): Promise<PluginInstallationDTO[]> {
    return await listPluginInstallations(db(this.env), storeId);
  }

  async getInstall(
    storeId: string,
    installId: string
  ): Promise<PluginInstallationDTO> {
    return await getPluginInstallation(db(this.env), storeId, installId);
  }

  async install(input: {
    storeId: string;
    releaseId: string;
    grantedCapabilities: string[];
    trustHash: string;
    actorId?: string;
  }): Promise<PluginInstallationDTO> {
    return await installPluginRelease({
      db: db(this.env),
      ...input,
    });
  }

  async setEnabled(
    storeId: string,
    installId: string,
    enabled: boolean,
    actorId?: string
  ): Promise<PluginInstallationDTO> {
    return await setPluginInstallationEnabled(
      db(this.env),
      storeId,
      installId,
      enabled,
      actorId
    );
  }

  async updateSettings(
    storeId: string,
    installId: string,
    settings: unknown,
    actorId?: string
  ): Promise<PluginInstallationDTO> {
    return await updatePluginInstallationSettings(
      db(this.env),
      storeId,
      installId,
      settings,
      actorId
    );
  }

  async uninstall(
    storeId: string,
    installId: string,
    actorId?: string
  ): Promise<PluginInstallationDTO> {
    return await uninstallPlugin(
      db(this.env),
      storeId,
      installId,
      actorId
    );
  }

  async listInvocations(
    storeId: string,
    installId: string,
    limit = 50
  ): Promise<PluginInvocationDTO[]> {
    const rows = await db(this.env)
      .select()
      .from(pluginInvocation)
      .where(
        and(
          eq(pluginInvocation.storeId, storeId),
          eq(pluginInvocation.installId, installId)
        )
      )
      .orderBy(desc(pluginInvocation.createdAt))
      .limit(Math.min(Math.max(limit, 1), 100));
    return rows.map(toPluginInvocationDTO);
  }

  async invokeHook(input: HookInvocationInput): Promise<unknown> {
    const exports = this.ctx.exports as unknown as {
      PluginHost?: (options: {
        props: { pluginId: string };
      }) => Fetcher;
    };
    if (!exports.PluginHost) {
      throw new CommerceError(
        "unexpected_state",
        "PluginHost entrypoint is not exported"
      );
    }

    const runner = new DynamicWorkerRunner({
      loader: this.env.LOADER,
      bundles: this.env.PLUGIN_BUNDLES,
      compatibilityDate: this.env.PLUGIN_COMPATIBILITY_DATE,
      hostFor: (pluginId) =>
        exports.PluginHost!({ props: { pluginId } }),
    });

    return await invokePluginHook({
      db: db(this.env),
      storeId: input.storeId,
      hook: input.hook,
      payload: input.payload,
      context: input.context,
      subject: input.subject,
      installId: input.installId,
      runner,
      tokenSecret: this.env.TOKEN_SECRET,
    });
  }
}
