import { describe, expect, test } from "vitest";

import {
  PLUGIN_HOOK_CAPABILITY,
  PluginManifestError,
  computePluginTrustHash,
  parsePluginManifest,
  pluginTrustContract,
} from "../../packages/plugin-sdk/src/index.ts";
import type { PluginManifestInput } from "../../packages/plugin-sdk/src/index.ts";

function base(overrides: PluginManifestInput = {}) {
  return {
    schemaVersion: 1,
    id: "acme.loyalty",
    name: "Acme Loyalty",
    version: "1.2.3",
    runtime: "sandboxed",
    capabilities: ["discounts:propose"],
    hooks: ["cart:calculate"],
    ...overrides,
  };
}

describe("plugin manifest", () => {
  test("parses the minimal manifest and the storefront action hook", () => {
    const manifest = parsePluginManifest(
      base({
        capabilities: ["storefront:ui"],
        hooks: ["storefront:action"],
      })
    );
    expect(manifest.id).toBe("acme.loyalty");
    expect(manifest.hooks).toEqual(["storefront:action"]);
    expect(PLUGIN_HOOK_CAPABILITY["storefront:action"]).toBe(
      "storefront:ui"
    );
  });

  test("rejects unknown fields, ids, versions and hooks", () => {
    // An unknown top-level key is not expressible in the input type, so it is
    // added through a spread (a non-fresh object) exactly as a JSON body would
    // arrive at the parser.
    const withExtraField = { ...base(), extra: true };
    expect(() => parsePluginManifest(withExtraField)).toThrow(
      PluginManifestError
    );
    expect(() => parsePluginManifest(base({ id: "Acme" }))).toThrow(
      PluginManifestError
    );
    expect(() => parsePluginManifest(base({ version: "1.0" }))).toThrow(
      PluginManifestError
    );
    expect(() =>
      parsePluginManifest(base({ hooks: ["cart:nope"] }))
    ).toThrow(PluginManifestError);
    expect(() =>
      parsePluginManifest(base({ capabilities: ["admin:everything"] }))
    ).toThrow(PluginManifestError);
  });

  test("network access requires hosts unless explicitly unrestricted", () => {
    expect(() =>
      parsePluginManifest(
        base({ capabilities: ["network:request"] })
      )
    ).toThrow(PluginManifestError);
    expect(
      parsePluginManifest(
        base({
          capabilities: ["network:request"],
          allowedHosts: ["api.example.com"],
        })
      ).allowedHosts
    ).toEqual(["api.example.com"]);
    expect(
      parsePluginManifest(
        base({ capabilities: ["network:request:unrestricted"] })
      ).id
    ).toBe("acme.loyalty");
  });

  test("storage requires the storage capability at install time", () => {
    const manifest = parsePluginManifest(
      base({ storage: { kv: {} } })
    );
    expect(manifest.storage).toEqual({ kv: {} });
  });

  test("trust hash is stable and covers UI, hooks and capabilities", async () => {
    const first = parsePluginManifest(
      base({ admin: { settings: [] }, storefront: { slots: {} } })
    );
    const reordered = parsePluginManifest(
      base({
        storefront: { slots: {} },
        admin: { settings: [] },
      })
    );
    expect(await computePluginTrustHash(first)).toBe(
      await computePluginTrustHash(reordered)
    );

    const changed = parsePluginManifest(
      base({
        capabilities: ["discounts:propose", "cart:read"],
      })
    );
    expect(await computePluginTrustHash(first)).not.toBe(
      await computePluginTrustHash(changed)
    );
    expect(pluginTrustContract(first)).toMatchObject({
      hooks: ["cart:calculate"],
      capabilities: ["discounts:propose"],
    });
  });

  test("trust hash binds declared resource limits", async () => {
    const limited = parsePluginManifest(
      base({ limits: { cpuMs: 20, wallMs: 100 } })
    );
    const raised = parsePluginManifest(
      base({ limits: { cpuMs: 20, wallMs: 5_000 } })
    );
    expect(await computePluginTrustHash(limited)).not.toBe(
      await computePluginTrustHash(raised)
    );
    expect(pluginTrustContract(limited)).toMatchObject({
      limits: { cpuMs: 20, wallMs: 100 },
    });
  });

  test("rejects out-of-range limits", () => {
    expect(() =>
      parsePluginManifest(base({ limits: { cpuMs: 101 } }))
    ).toThrow(PluginManifestError);
    expect(() =>
      parsePluginManifest(base({ limits: { wallMs: 0 } }))
    ).toThrow(PluginManifestError);
  });
});
