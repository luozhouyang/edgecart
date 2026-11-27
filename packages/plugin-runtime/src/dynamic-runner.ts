import type {
  HookResponse,
  PluginManifest,
} from "@edgecart/plugin-sdk";
import type { PluginReleaseRow } from "@edgecart/commerce-core";
import type { PluginRunner, PluginRunnerInput } from "./dispatch";

const DEFAULT_COMPATIBILITY_DATE = "2026-11-24";

export interface DynamicWorkerRunnerOptions {
  loader: WorkerLoader;
  bundles: R2Bucket;
  /**
   * Returns the loopback binding for `ctx.exports.PluginHost`. Keeping this
   * as a function lets the kernel pass its own ExecutionContext while tests
   * can inject a fake.
   */
  hostFor(pluginId: string): Fetcher;
  compatibilityDate?: string;
}

async function sha256Hex(value: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", value);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function parseHookResponse(value: unknown): HookResponse {
  if (
    typeof value !== "object" ||
    value === null ||
    typeof (value as { ok?: unknown }).ok !== "boolean"
  ) {
    return {
      ok: false,
      error: { code: "INVALID_RESPONSE", message: "Invalid hook response" },
    };
  }
  return value as HookResponse;
}

/**
 * Runs a sandboxed plugin bundle in a Dynamic Worker with no outbound
 * network and only the loopback HOST binding. The worker ID is stable for a
 * release (plugin + version + bundle hash), so warm isolates can be reused.
 */
export class DynamicWorkerRunner implements PluginRunner {
  constructor(private readonly options: DynamicWorkerRunnerOptions) {}

  async run(input: PluginRunnerInput): Promise<HookResponse> {
    const { release, invocation, limits } = input;
    const workerId = `plugin:${release.pluginId}@${release.version}:${release.bundleHash}`;

    const stub = this.options.loader.get(workerId, async () => {
      const bundle = await this.options.bundles.get(release.bundleKey);
      if (!bundle) {
        throw new Error(`Plugin bundle not found: ${release.bundleKey}`);
      }
      // Hash the stored bytes, exactly as publish verified them. Decoding is
      // only for the module source.
      const bytes = await bundle.arrayBuffer();
      const actualHash = await sha256Hex(bytes);
      if (actualHash !== release.bundleHash) {
        throw new Error(
          `Plugin bundle hash mismatch for ${release.pluginId}@${release.version}`
        );
      }
      const code = new TextDecoder().decode(bytes);
      return {
        compatibilityDate:
          this.options.compatibilityDate ?? DEFAULT_COMPATIBILITY_DATE,
        mainModule: "backend.js",
        modules: { "backend.js": code },
        env: {
          HOST: this.options.hostFor(release.pluginId),
        },
        globalOutbound: null,
        limits,
      };
    });

    const entrypoint = stub.getEntrypoint(undefined, { limits });
    const response = await entrypoint.fetch(
      new Request("https://plugin.invoke/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(invocation),
      })
    );

    if (!response.ok) {
      return {
        ok: false,
        error: {
          code: "PLUGIN_ERROR",
          message: `Plugin returned HTTP ${response.status}`,
        },
      };
    }

    try {
      return parseHookResponse(await response.json());
    } catch {
      return {
        ok: false,
        error: { code: "INVALID_RESPONSE", message: "Invalid response body" },
      };
    }
  }
}

export function pluginWorkerId(
  release: Pick<PluginReleaseRow, "pluginId" | "version" | "bundleHash">
): string {
  return `plugin:${release.pluginId}@${release.version}:${release.bundleHash}`;
}

export function pluginLimits(
  manifest: PluginManifest
): { cpuMs: number; subRequests: number } {
  return {
    cpuMs: manifest.limits?.cpuMs ?? 50,
    subRequests: manifest.limits?.subRequests ?? 20,
  };
}
