import { beforeEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";

import {
  pluginAuditLog,
  pluginInstallation,
  pluginInvocation,
  pluginRelease,
  type CommerceDatabase,
} from "../../packages/commerce-core/src/index.ts";
import { parsePluginManifest, type PluginHookResultValue, type PluginManifest } from "../../packages/plugin-sdk/src/index.ts";
import type { PluginSettings } from "@edgecart/contract";
import {
  REDACTED_SETTING_VALUE,
  redactSettingsValues,
  settingsForPlugin,
} from "../../packages/plugin-blocks/src/index.ts";import {
  getPluginInstallation,
  installPluginRelease,
  invokeAdminInteraction,
  publishPluginRelease,
  setPluginInstallationEnabled,
  updatePluginInstallationSettings,
  upgradePluginInstallation,
  type PluginRunner,
} from "../../packages/plugin-runtime/src/index.ts";
import {
  assertPluginSettingsSchema,
  changedSettingKeys,
  normalizePluginSettingsUpdate,
  pluginSettingsView,
  settingsSchemaForManifest,
} from "../../packages/plugin-runtime/src/settings.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

const TOKEN_SECRET = "{{SECRET_admin_token}}";

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function manifest(
  overrides: Partial<PluginManifest> = {}
): PluginManifest {
  return parsePluginManifest({
    schemaVersion: 1,
    id: "acme.console",
    name: "Acme Console",
    version: "1.0.0",
    runtime: "sandboxed",
    capabilities: ["admin:ui", "settings"],
    hooks: ["admin:interaction"],
    admin: {
      pages: [
        { path: "overview", label: "Overview" },
        { path: "settings", label: "Settings" },
      ],
      settings: [
        { name: "mode", label: "Mode", type: "select", options: [
          { label: "Live", value: "live" },
          { label: "Test", value: "test" },
        ] },
        { name: "api_key", label: "API key", type: "secret" },
      ],
    },
    ...overrides,
  });
}

let db: CommerceDatabase;
let storeId = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
});

async function publish(pluginManifest: PluginManifest) {
  return await publishPluginRelease({
    db,
    manifest: pluginManifest,
    bundleKey: `bundles/${pluginManifest.id}/${pluginManifest.version}.js`,
    bundleHash: await sha256Hex("bundle"),
  });
}

async function install(pluginManifest: PluginManifest) {
  const release = await publish(pluginManifest);
  const installation = await installPluginRelease({
    db,
    storeId,
    releaseId: release.id,
    grantedCapabilities: pluginManifest.capabilities,
    trustHash: release.trustHash,
    actorId: "user_1",
  });
  return { release, installation };
}

describe("admin console interactions", () => {
  test("loads a page in the sandbox and audits it without values", async () => {
    const pluginManifest = manifest();
    const { installation } = await install(pluginManifest);
    await updatePluginInstallationSettings(db, storeId, installation.id, {
      mode: "live",
      api_key: "{{SECRET_plugin_key}}",
    }, undefined, TOKEN_SECRET);

    let captured: Parameters<PluginRunner["run"]>[0] | null = null;
    const blocks: PluginHookResultValue[] = [
      { type: "header", text: "Overview" },
      {
        type: "table",
        columns: [
          { key: "id", label: "Job" },
          { key: "status", label: "Status", format: "badge" },
        ],
        rows: [{ id: "job_1", status: "ok" }],
      },
    ];
    const runner: PluginRunner = {
      async run(input) {
        captured = input;
        return {
          ok: true,
          value: {
            blocks,
            toast: { type: "info", message: "Loaded" },
          },
        };
      },
    };

    const response = await invokeAdminInteraction({
      db,
      storeId,
      installId: installation.id,
      actorId: "user_1",
      requestId: "req_admin_page",
      interaction: { type: "page_load", page: "overview" },
      runner,
      tokenSecret: TOKEN_SECRET,
    });

    expect(response.blocks[0]).toMatchObject({ type: "header", text: "Overview" });
    expect(response.toast).toEqual({ type: "info", message: "Loaded" });

    expect(captured).not.toBeNull();
    expect(captured!.invocation.hook).toBe("admin:interaction");
    expect(captured!.invocation.context.actor).toEqual({
      type: "admin",
      id: "user_1",
    });
    // Secret settings never enter the invocation config.
    expect(captured!.invocation.config).toEqual({ mode: "live" });

    const invocations = await db
      .select()
      .from(pluginInvocation)
      .where(eq(pluginInvocation.installId, installation.id));
    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toMatchObject({
      hook: "admin:interaction",
      status: "ok",
    });

    const audits = await db
      .select()
      .from(pluginAuditLog)
      .where(eq(pluginAuditLog.storeId, storeId));
    const pageAudit = audits.find((row) => row.action === "plugin.admin.page");
    expect(pageAudit).toMatchObject({
      installId: installation.id,
      actorId: "user_1",
    });
    expect(pageAudit?.detail).toMatchObject({ page: "overview" });
    expect(JSON.stringify(pageAudit?.detail)).not.toContain("{{SECRET");
  });

  test("dispatches form submissions and only records identifiers", async () => {
    const pluginManifest = manifest();
    const { installation } = await install(pluginManifest);

    const runner: PluginRunner = {
      async run(input) {
        expect(input.invocation.payload).toMatchObject({
          type: "form_submit",
          page: "settings",
          action_id: "save_settings",
          values: { mode: "test" },
        });
        return {
          ok: true,
          value: {
            blocks: [{ type: "section", text: "Saved" }],
            toast: { type: "success", message: "Saved" },
            refresh: true,
          },
        };
      },
    };

    const response = await invokeAdminInteraction({
      db,
      storeId,
      installId: installation.id,
      actorId: "user_1",
      requestId: "req_admin_action",
      interaction: {
        type: "form_submit",
        page: "settings",
        action_id: "save_settings",
        block_id: "settings",
        values: { mode: "test", api_key: "{{SECRET_new_key}}" },
      },
      runner,
      tokenSecret: TOKEN_SECRET,
    });
    expect(response.refresh).toBe(true);

    const audits = await db
      .select()
      .from(pluginAuditLog)
      .where(eq(pluginAuditLog.storeId, storeId));
    const actionAudit = audits.find((row) => row.action === "plugin.admin.action");
    expect(actionAudit?.detail).toMatchObject({
      page: "settings",
      action_id: "save_settings",
      block_id: "settings",
    });
    expect(JSON.stringify(actionAudit?.detail)).not.toContain("{{SECRET");
  });

  test("rejects undeclared pages and unavailable installations", async () => {
    const pluginManifest = manifest();
    const { release, installation } = await install(pluginManifest);

    const runner: PluginRunner = {
      async run() {
        throw new Error("must not run");
      },
    };

    await expect(
      invokeAdminInteraction({
        db,
        storeId,
        installId: installation.id,
        actorId: "user_1",
        requestId: "req_missing_page",
        interaction: { type: "page_load", page: "missing" },
        runner,
        tokenSecret: TOKEN_SECRET,
      })
    ).rejects.toMatchObject({ type: "invalid_data" });

    await setPluginInstallationEnabled(db, storeId, installation.id, false);
    await expect(
      invokeAdminInteraction({
        db,
        storeId,
        installId: installation.id,
        actorId: "user_1",
        requestId: "req_disabled",
        interaction: { type: "page_load", page: "overview" },
        runner,
        tokenSecret: TOKEN_SECRET,
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "plugin_admin_unavailable",
    });

    await setPluginInstallationEnabled(db, storeId, installation.id, true);
    await db
      .update(pluginRelease)
      .set({ yankedAt: new Date() })
      .where(eq(pluginRelease.id, release.id));
    await expect(
      invokeAdminInteraction({
        db,
        storeId,
        installId: installation.id,
        actorId: "user_1",
        requestId: "req_yanked",
        interaction: { type: "page_load", page: "overview" },
        runner,
        tokenSecret: TOKEN_SECRET,
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "plugin_admin_unavailable",
    });
  });

  test("blocks the console when the marketplace revoked the release", async () => {
    const pluginManifest = manifest();
    const { release, installation } = await install(pluginManifest);
    await db
      .update(pluginRelease)
      .set({ marketplaceRevokedAt: new Date() })
      .where(eq(pluginRelease.id, release.id));

    const runner: PluginRunner = {
      async run() {
        throw new Error("must not run");
      },
    };

    await expect(
      invokeAdminInteraction({
        db,
        storeId,
        installId: installation.id,
        actorId: "user_1",
        requestId: "req_marketplace_revoked",
        interaction: { type: "page_load", page: "overview" },
        runner,
        tokenSecret: TOKEN_SECRET,
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "plugin_admin_unavailable",
      message: "The plugin console is not available for this release",
    });
  });

  test("turns plugin failures and invalid responses into safe errors", async () => {
    const pluginManifest = manifest();
    const { installation } = await install(pluginManifest);

    await expect(
      invokeAdminInteraction({
        db,
        storeId,
        installId: installation.id,
        actorId: "user_1",
        requestId: "req_fail",
        interaction: { type: "page_load", page: "overview" },
        runner: {
          async run() {
            return {
              ok: false,
              error: { code: "PLUGIN_ERROR", message: "secret stack" },
            };
          },
        },
        tokenSecret: TOKEN_SECRET,
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "plugin_admin_failed",
      message: expect.not.stringContaining("secret stack"),
    });

    await expect(
      invokeAdminInteraction({
        db,
        storeId,
        installId: installation.id,
        actorId: "user_1",
        requestId: "req_invalid",
        interaction: { type: "page_load", page: "overview" },
        runner: {
          async run() {
            return {
              ok: true,
              value: { blocks: [{ type: "script", src: "evil.js" }] },
            };
          },
        },
        tokenSecret: TOKEN_SECRET,
      })
    ).rejects.toMatchObject({
      type: "conflict",
      code: "plugin_admin_invalid_response",
    });
  });

  test("drops a stored secret when the next release de-types the field", async () => {
    const v1 = manifest();
    const { installation } = await install(v1);
    await updatePluginInstallationSettings(db, storeId, installation.id, {
      mode: "live",
      api_key: "{{SECRET_upgrade_secret}}",
    }, undefined, TOKEN_SECRET);

    const v2 = manifest({
      version: "2.0.0",
      admin: {
        pages: [
          { path: "overview", label: "Overview" },
          { path: "settings", label: "Settings" },
        ],
        settings: [
          {
            name: "mode",
            label: "Mode",
            type: "select",
            options: [{ label: "Live", value: "live" }],
          },
          // v2 accidentally declares the previously secret field as a normal
          // string. The stored secret must not become readable.
          { name: "api_key", label: "API key", type: "string" },
        ],
      },
    });
    const release = await publish(v2);
    await upgradePluginInstallation({
      db,
      storeId,
      installId: installation.id,
      releaseId: release.id,
      trustHash: release.trustHash,
      grantedCapabilities: v2.capabilities,
      actorId: "user_1",
    });

    const [stored] = await db
      .select()
      .from(pluginInstallation)
      .where(eq(pluginInstallation.id, installation.id));
    expect(stored.settings).toEqual({ mode: "live" });
    expect(
      (await getPluginInstallation(db, storeId, installation.id)).settings
    ).toEqual({ mode: "live" });

    let config: PluginSettings | undefined;
    await invokeAdminInteraction({
      db,
      storeId,
      installId: installation.id,
      actorId: "user_1",
      requestId: "req_after_upgrade",
      interaction: { type: "page_load", page: "overview" },
      runner: {
        async run(input) {
          config = input.invocation.config;
          return {
            ok: true,
            value: { blocks: [{ type: "header", text: "Overview" }] },
          };
        },
      },
      tokenSecret: TOKEN_SECRET,
    });
    expect(config).toEqual({ mode: "live" });
  });
});

describe("admin console installation requirements", () => {
  test("requires admin:ui and the admin:interaction hook for pages", async () => {
    const missingCapability = manifest({
      id: "acme.nocap",
      capabilities: ["settings"],
    });
    const capabilityRelease = await publish(missingCapability);
    await expect(
      installPluginRelease({
        db,
        storeId,
        releaseId: capabilityRelease.id,
        grantedCapabilities: missingCapability.capabilities,
        trustHash: capabilityRelease.trustHash,
      })
    ).rejects.toMatchObject({
      type: "invalid_data",
      message: expect.stringContaining("admin:ui"),
    });

    const missingHook = manifest({
      id: "acme.nohook",
      hooks: [],
    });
    const hookRelease = await publish(missingHook);
    await expect(
      installPluginRelease({
        db,
        storeId,
        releaseId: hookRelease.id,
        grantedCapabilities: missingHook.capabilities,
        trustHash: hookRelease.trustHash,
      })
    ).rejects.toMatchObject({
      type: "invalid_data",
      message: expect.stringContaining("admin:interaction"),
    });
  });
});

describe("plugin settings bridge helpers", () => {
  test("returns secret markers instead of stored values", () => {
    const pluginManifest = manifest();
    const schema = settingsSchemaForManifest(pluginManifest);
    const view = pluginSettingsView(schema, {
      mode: "live",
      api_key: "{{SECRET_plugin_key}}",
    });
    expect(view.settings).toEqual({
      mode: "live",
      api_key: REDACTED_SETTING_VALUE,
    });
    expect(view.secret_configured).toEqual({ api_key: true });

    const legacy = pluginSettingsView(schema, {
      mode: "live",
      api_key: "{{SECRET_plugin_key}}",
      legacy_secret: "{{SECRET_legacy}}",
    });
    expect(legacy.settings).toEqual({
      mode: "live",
      api_key: REDACTED_SETTING_VALUE,
    });
    expect(JSON.stringify(legacy)).not.toContain("{{SECRET_legacy}}");
  });

  test("schema-scopes admin and plugin views so removed keys cannot leak", () => {
    const schema = settingsSchemaForManifest(manifest());
    const stored = {
      mode: "live",
      api_key: "{{SECRET_legacy_key}}",
      removed_secret: "{{SECRET_removed}}",
    };
    expect(redactSettingsValues(schema, stored)).toEqual({
      mode: "live",
      api_key: REDACTED_SETTING_VALUE,
    });
    expect(settingsForPlugin(schema, stored)).toEqual({ mode: "live" });
  });

  test("preserves omitted and sentinel secrets and reports changed keys", () => {
    const pluginManifest = manifest();
    const schema = settingsSchemaForManifest(pluginManifest);
    const existing = {
      mode: "live",
      api_key: "{{SECRET_plugin_key}}",
    };
    expect(
      normalizePluginSettingsUpdate(schema, { mode: "test" }, existing)
    ).toEqual({ mode: "test", api_key: "{{SECRET_plugin_key}}" });
    expect(
      normalizePluginSettingsUpdate(
        schema,
        { mode: "test", api_key: REDACTED_SETTING_VALUE },
        existing
      )
    ).toEqual({ mode: "test", api_key: "{{SECRET_plugin_key}}" });
    const rotated = normalizePluginSettingsUpdate(
      schema,
      { mode: "test", api_key: "{{SECRET_rotated}}" },
      existing
    );
    expect(rotated).toEqual({
      mode: "test",
      api_key: "{{SECRET_rotated}}",
    });
    expect(changedSettingKeys(existing, rotated)).toEqual(["api_key", "mode"]);
  });

  test("rejects settings writes without a schema", async () => {
    const pluginManifest = manifest({
      id: "acme.nosettings",
      capabilities: ["admin:ui"],
      hooks: ["admin:interaction"],
      admin: {
        pages: [{ path: "overview", label: "Overview" }],
      },
    });
    const { installation } = await install(pluginManifest);
    const fetched = await getPluginInstallation(db, storeId, installation.id);
    expect(fetched.grantedCapabilities).toEqual(["admin:ui"]);
    const schema = settingsSchemaForManifest(pluginManifest);
    expect(schema).toEqual([]);
    expect(() => assertPluginSettingsSchema(schema)).toThrow(
      /settings schema/
    );
  });
});

describe("PluginHost settings bridge", () => {
  test("rejects settings access when the manifest has no schema", async () => {
    const { env } = await import("cloudflare:workers");
    const { PluginHost, signInvocationToken } = await import(
      "../../packages/plugin-runtime/src/index.ts"
    );
    const pluginManifest = manifest({
      id: "acme.bridge-nosettings",
      capabilities: ["admin:ui", "settings"],
      admin: { pages: [{ path: "overview", label: "Overview" }] },
    });
    const { installation } = await install(pluginManifest);
    const token = await signInvocationToken(TOKEN_SECRET, {
      v: 1,
      installId: installation.id,
      storeId,
      pluginId: pluginManifest.id,
      capabilities: pluginManifest.capabilities,
      requestId: "req_bridge_missing_schema",
      exp: Date.now() + 60_000,
    });
    const host = new PluginHost(
      { props: { pluginId: pluginManifest.id } } as never,
      { DB: env.DB, TOKEN_SECRET } as never
    );
    await expect(host.settingsGet(token)).rejects.toThrow(/settings schema/);
    await expect(
      host.settingsSet(token, { mode: "test" })
    ).rejects.toThrow(/settings schema/);
  });

  test("injects a secret into an outbound header without exposing it to the plugin", async () => {
    const { env } = await import("cloudflare:workers");
    const { PluginHost, signInvocationToken } = await import(
      "../../packages/plugin-runtime/src/index.ts"
    );
    const pluginManifest = manifest({
      id: "acme.egress",
      capabilities: ["admin:ui", "settings", "network:request"],
      allowedHosts: ["api.example.com", "other.example.com"],
      hooks: ["admin:interaction"],
      admin: {
        pages: [
          { path: "overview", label: "Overview" },
          { path: "settings", label: "Settings" },
        ],
        settings: [
          {
            name: "mode",
            label: "Mode",
            type: "select",
            options: [{ label: "Live", value: "live" }],
          },
          {
            name: "api_key",
            label: "API key",
            type: "secret",
            egressHosts: ["api.example.com"],
          },
        ],
      },
    });
    const { installation } = await install(pluginManifest);
    await updatePluginInstallationSettings(
      db,
      storeId,
      installation.id,
      { mode: "live", api_key: "{{SECRET_egress_key}}" },
      "user_1",
      TOKEN_SECRET
    );
    const token = await signInvocationToken(TOKEN_SECRET, {
      v: 1,
      installId: installation.id,
      storeId,
      pluginId: pluginManifest.id,
      capabilities: pluginManifest.capabilities,
      requestId: "req_egress",
      exp: Date.now() + 60_000,
    });
    const host = new PluginHost(
      { props: { pluginId: pluginManifest.id } } as never,
      { DB: env.DB, TOKEN_SECRET } as never
    );

    const originalFetch = globalThis.fetch;
    let targetAuthorization: string | null = null;
    (globalThis as { fetch: typeof fetch }).fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit
    ) => {
      const requestUrl =
        input instanceof Request ? input.url : input.toString();
      const url = new URL(requestUrl);
      if (url.hostname === "cloudflare-dns.com") {
        return Response.json({
          Status: 0,
          Answer: [{ type: 1, data: "93.184.216.34" }],
        });
      }
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined)
      );
      targetAuthorization = headers.get("authorization");
      return Response.json({ ok: true });
    }) as typeof fetch;

    try {
      const response = await host.httpFetch(token, {
        url: "https://api.example.com/resource",
        secret_headers: {
          Authorization: { setting: "api_key", prefix: "Bearer " },
        },
      });
      expect(response.status).toBe(200);
      expect(targetAuthorization).toBe("Bearer {{SECRET_egress_key}}");

      await expect(
        host.httpFetch(token, {
          url: "http://api.example.com/resource",
          secret_headers: {
            Authorization: { setting: "api_key" },
          },
        })
      ).rejects.toThrow("INVALID_SECRET_HEADER");
      await expect(
        host.httpFetch(token, {
          url: "https://other.example.com/resource",
          secret_headers: {
            Authorization: { setting: "api_key" },
          },
        })
      ).rejects.toThrow("SECRET_HOST_DENIED");
      await expect(
        host.httpFetch(token, {
          url: "https://api.example.com/resource",
          secret_headers: {
            "X-Mode": { setting: "mode" },
          },
        })
      ).rejects.toThrow("SECRET_DENIED");
      await expect(
        host.httpFetch(token, {
          url: "https://api.example.com/resource",
          secret_headers: {
            Authorization: { setting: "api_key", prefix: "Bearer\r\nX-Evil:" },
          },
        })
      ).rejects.toThrow("INVALID_SECRET_HEADER");
    } finally {
      (globalThis as { fetch: typeof fetch }).fetch = originalFetch;
    }

    const view = await host.settingsGet(token);
    expect(JSON.stringify(view)).not.toContain("{{SECRET_egress_key}}");
  });

  test("tolerates one DNS family failing and rejects private answers", async () => {
    const { env } = await import("cloudflare:workers");
    const { PluginHost, signInvocationToken } = await import(
      "../../packages/plugin-runtime/src/index.ts"
    );
    const hosts = [
      "aaaa-only.example.com",
      "private.example.com",
      "resolver-failure.example.com",
      "partial.example.com",
    ];
    const pluginManifest = manifest({
      id: "acme.dns",
      capabilities: ["network:request"],
      allowedHosts: hosts,
      hooks: [],
      admin: undefined,
    });
    const { installation } = await install(pluginManifest);
    const token = await signInvocationToken(TOKEN_SECRET, {
      v: 1,
      installId: installation.id,
      storeId,
      pluginId: pluginManifest.id,
      capabilities: pluginManifest.capabilities,
      requestId: "req_dns",
      exp: Date.now() + 60_000,
    });
    const host = new PluginHost(
      { props: { pluginId: pluginManifest.id } } as never,
      { DB: env.DB, TOKEN_SECRET } as never
    );

    const originalFetch = globalThis.fetch;
    (globalThis as { fetch: typeof fetch }).fetch = (async (
      input: RequestInfo | URL
    ) => {
      const requestUrl =
        input instanceof Request ? input.url : input.toString();
      const url = new URL(requestUrl);
      if (url.hostname !== "cloudflare-dns.com") {
        return Response.json({ ok: true });
      }
      const name = url.searchParams.get("name") ?? "";
      const type = url.searchParams.get("type");
      if (name === "aaaa-only.example.com") {
        return type === "AAAA"
          ? Response.json({
              Status: 0,
              Answer: [{ type: 28, data: "2606:4700:4700::1111" }],
            })
          : Response.json({ Status: 0 });
      }
      if (name === "private.example.com") {
        return type === "A"
          ? Response.json({
              Status: 0,
              Answer: [{ type: 1, data: "10.0.0.1" }],
            })
          : Response.json({ Status: 2 });
      }
      if (name === "partial.example.com") {
        return type === "AAAA"
          ? Response.json({
              Status: 0,
              Answer: [{ type: 28, data: "2606:4700:4700::1111" }],
            })
          : new Response("resolver failed", { status: 503 });
      }
      return new Response("resolver failed", { status: 503 });
    }) as typeof fetch;

    try {
      await expect(
        host.httpFetch(token, { url: "https://aaaa-only.example.com/x" })
      ).resolves.toMatchObject({ status: 200 });
      await expect(
        host.httpFetch(token, { url: "https://partial.example.com/x" })
      ).resolves.toMatchObject({ status: 200 });
      await expect(
        host.httpFetch(token, { url: "https://private.example.com/x" })
      ).rejects.toThrow("HOST_DENIED");
      await expect(
        host.httpFetch(token, {
          url: "https://resolver-failure.example.com/x",
        })
      ).rejects.toThrow("DNS_CHECK_FAILED");
    } finally {
      (globalThis as { fetch: typeof fetch }).fetch = originalFetch;
    }
  });

  test("reads secret markers and writes with write-only semantics", async () => {
    const { env } = await import("cloudflare:workers");
    const { PluginHost, decryptSecret, signInvocationToken } = await import(
      "../../packages/plugin-runtime/src/index.ts"
    );
    const pluginManifest = manifest();
    const { installation } = await install(pluginManifest);
    await updatePluginInstallationSettings(db, storeId, installation.id, {
      mode: "live",
      api_key: "{{SECRET_plugin_key}}",
    }, undefined, TOKEN_SECRET);
    const token = await signInvocationToken(TOKEN_SECRET, {
      v: 1,
      installId: installation.id,
      storeId,
      pluginId: pluginManifest.id,
      capabilities: pluginManifest.capabilities,
      requestId: "req_bridge",
      exp: Date.now() + 60_000,
    });
    const host = new PluginHost(
      { props: { pluginId: pluginManifest.id } } as never,
      { DB: env.DB, TOKEN_SECRET } as never
    );

    const read = await host.settingsGet(token);
    expect(read.settings).toEqual({
      mode: "live",
      api_key: REDACTED_SETTING_VALUE,
    });
    expect(read.secret_configured).toEqual({ api_key: true });

    const unchanged = await host.settingsSet(token, {
      mode: "test",
      api_key: REDACTED_SETTING_VALUE,
    });
    expect(unchanged.settings).toEqual({
      mode: "test",
      api_key: REDACTED_SETTING_VALUE,
    });
    expect(unchanged.secret_configured).toEqual({ api_key: true });
    let [stored] = await db
      .select()
      .from(pluginInstallation)
      .where(eq(pluginInstallation.id, installation.id));
    expect(stored.settings.mode).toBe("test");
    expect(stored.settings.api_key).toMatch(/^enc:v2:/);
    expect(
      await decryptSecret(TOKEN_SECRET, stored.settings.api_key as string)
    ).toBe("{{SECRET_plugin_key}}");

    await host.settingsSet(token, {
      mode: "test",
      api_key: "{{SECRET_rotated}}",
    });
    [stored] = await db
      .select()
      .from(pluginInstallation)
      .where(eq(pluginInstallation.id, installation.id));
    expect(stored.settings.mode).toBe("test");
    expect(stored.settings.api_key).toMatch(/^enc:v2:/);
    expect(
      await decryptSecret(TOKEN_SECRET, stored.settings.api_key as string)
    ).toBe("{{SECRET_rotated}}");
    expect(stored.settings.api_key).not.toBe("{{SECRET_rotated}}");

    const audits = await db
      .select()
      .from(pluginAuditLog)
      .where(eq(pluginAuditLog.storeId, storeId));
    const pluginUpdates = audits.filter(
      (row) => row.action === "plugin.settings.plugin_update"
    );
    expect(pluginUpdates.map((row) => row.detail)).toEqual([
      { keys: ["mode"] },
      { keys: ["api_key"] },
    ]);
    expect(JSON.stringify(pluginUpdates)).not.toContain("{{SECRET");
  });
});
