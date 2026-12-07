import { beforeEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";

import {
  pluginAuditLog,
  pluginInstallation,
  pluginInvocation,
  pluginRelease,
  pluginUsage,
  type CommerceDatabase,
} from "../../packages/commerce-core/src/index.ts";
import { computePluginTrustHash, isPluginHookResultObject, parsePluginManifest, type PluginHookResultValue, type PluginManifest, type PluginStorageValue } from "../../packages/plugin-sdk/src/index.ts";
import type { PluginSettings } from "@edgecart/contract";
import { REDACTED_SETTING_VALUE } from "../../packages/plugin-blocks/src/index.ts";
import {
  getActivePluginInstallationsForHook,
  getPluginInstallation,
  getPluginKv,
  decryptSecret,
  installPluginRelease,
  invokePluginHook,
  listPluginInstallations,
  PluginRunnerError,
  publishPluginRelease,
  putPluginKv,
  reencryptPluginInstallationSecrets,
  setPluginInstallationEnabled,
  uninstallPlugin,
  updatePluginInstallationSettings,
  verifyInvocationToken,
  type PluginRunner,
} from "../../packages/plugin-runtime/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

const TOKEN_SECRET = "test-plugin-token-secret";

/**
 * A JavaScript caller can pass anything to the storage boundary; the runtime
 * validates the value and must reject a non-JSON `undefined`.
 */
function untrustedStorageValue(
  value: PluginStorageValue | undefined
): PluginStorageValue {
  return value as PluginStorageValue;
}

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
    id: "acme.loyalty",
    name: "Acme Loyalty",
    version: "1.0.0",
    runtime: "sandboxed",
    capabilities: ["discounts:propose", "storage"],
    hooks: ["cart:calculate"],
    storage: { kv: {} },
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

async function publish(
  pluginManifest: PluginManifest,
  bundle = "export default { fetch() { return new Response('ok'); } };"
) {
  return await publishPluginRelease({
    db,
    manifest: pluginManifest,
    bundleKey: `bundles/${pluginManifest.id}/${pluginManifest.version}.js`,
    bundleHash: await sha256Hex(bundle),
  });
}

describe("plugin releases and installations", () => {
  test("publishes, installs, configures and uninstalls a plugin", async () => {
    const pluginManifest = manifest();
    const release = await publish(pluginManifest);

    expect(release.pluginId).toBe("acme.loyalty");
    expect(release.trustHash).toBe(
      await computePluginTrustHash(pluginManifest)
    );

    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
      actorId: "user_1",
    });
    expect(installed.status).toBe("active");
    expect(installed.grantedCapabilities).toEqual(
      pluginManifest.capabilities
    );

    const fetched = await getPluginInstallation(db, storeId, installed.id);
    expect(fetched.id).toBe(installed.id);

    const active = await getActivePluginInstallationsForHook(
      db,
      storeId,
      "cart:calculate"
    );
    expect(active.map((entry) => entry.installation.id)).toEqual([
      installed.id,
    ]);

    const disabled = await setPluginInstallationEnabled(
      db,
      storeId,
      installed.id,
      false
    );
    expect(disabled.status).toBe("disabled");
    expect(
      await getActivePluginInstallationsForHook(
        db,
        storeId,
        "cart:calculate"
      )
    ).toHaveLength(0);

    await setPluginInstallationEnabled(db, storeId, installed.id, true);
    const updated = await updatePluginInstallationSettings(
      db,
      storeId,
      installed.id,
      { pointsPerUnit: 2 }
    );
    expect(updated.settings).toEqual({ pointsPerUnit: 2 });

    await putPluginKv(db, installed.id, storeId, "member:cus_1", {
      points: 10,
    });
    expect(
      await getPluginKv(db, installed.id, storeId, "member:cus_1")
    ).toEqual({ points: 10 });

    const listed = await listPluginInstallations(db, storeId);
    expect(listed.map((entry) => entry.id)).toEqual([installed.id]);

    await uninstallPlugin(db, storeId, installed.id);
    expect(await listPluginInstallations(db, storeId)).toHaveLength(0);

    const audits = await db
      .select()
      .from(pluginAuditLog)
      .where(eq(pluginAuditLog.storeId, storeId));
    expect(audits.map((row) => row.action).sort()).toEqual(
      [
        "plugin.disable",
        "plugin.enable",
        "plugin.install",
        "plugin.settings.update",
        "plugin.uninstall",
      ].sort()
    );
    expect(
      audits.find((row) => row.action === "plugin.settings.update")?.detail
    ).toEqual({ keys: ["pointsPerUnit"] });

    // Uninstall frees the unique store/plugin slot, so the same plugin can be
    // installed again with a fresh consent row.
    const reinstalled = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
      actorId: "user_1",
    });
    expect(reinstalled.status).toBe("active");
    expect(reinstalled.id).not.toBe(installed.id);
  });

  test("rejects non-JSON and byte-oversize storage values", async () => {
    const pluginManifest = manifest();
    const release = await publish(pluginManifest);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });

    await expect(
      putPluginKv(
        db,
        installed.id,
        storeId,
        "undefined",
        untrustedStorageValue(undefined)
      )
    ).rejects.toMatchObject({ type: "invalid_data" });

    // 30k CJK characters are ~90 KB in UTF-8 but only 30k UTF-16 units; the
    // cap must be measured in bytes.
    await expect(
      putPluginKv(db, installed.id, storeId, "wide", {
        value: "界".repeat(30_000),
      })
    ).rejects.toMatchObject({ type: "invalid_data" });
  });

  test("re-checks sync-hook capacity when re-enabling a plugin", async () => {
    async function installCartPlugin(id: string) {
      const definition = manifest({
        id,
        name: id,
        capabilities: ["discounts:propose"],
        storage: undefined,
      });
      const release = await publish(definition);
      return await installPluginRelease({
        db,
        storeId,
        releaseId: release.id,
        grantedCapabilities: definition.capabilities,
        trustHash: release.trustHash,
      });
    }

    const first = await installCartPlugin("acme.slot1");
    await installCartPlugin("acme.slot2");
    await installCartPlugin("acme.slot3");

    await setPluginInstallationEnabled(db, storeId, first.id, false);
    await installCartPlugin("acme.slot4");

    await expect(
      setPluginInstallationEnabled(db, storeId, first.id, true)
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("serializes concurrent installs at the sync-hook capacity", async () => {
    async function releaseFor(id: string) {
      const definition = manifest({
        id,
        name: id,
        capabilities: ["discounts:propose"],
        storage: undefined,
      });
      return { definition, release: await publish(definition) };
    }

    const releases = await Promise.all(
      ["acme.concurrent1", "acme.concurrent2", "acme.concurrent3", "acme.concurrent4"].map(
        releaseFor
      )
    );
    const results = await Promise.allSettled(
      releases.map(({ definition, release }) =>
        installPluginRelease({
          db,
          storeId,
          releaseId: release.id,
          grantedCapabilities: definition.capabilities,
          trustHash: release.trustHash,
        })
      )
    );

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      3
    );
    expect(
      await getActivePluginInstallationsForHook(db, storeId, "cart:calculate")
    ).toHaveLength(3);
  });

  test("keeps usage counters after uninstall", async () => {
    const pluginManifest = manifest({
      capabilities: ["discounts:propose"],
      storage: undefined,
    });
    const release = await publish(pluginManifest);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });
    await invokePluginHook({
      db,
      storeId,
      hook: "cart:calculate",
      payload: {},
      context: { requestId: "req_usage_uninstall", currency: "usd" },
      runner: {
        async run() {
          return { ok: true, value: { adjustments: [] } };
        },
      },
      tokenSecret: TOKEN_SECRET,
    });

    await uninstallPlugin(db, storeId, installed.id);
    const usage = await db
      .select()
      .from(pluginUsage)
      .where(eq(pluginUsage.installId, installed.id));
    expect(usage).toHaveLength(1);
    expect(usage[0]?.invocations).toBe(1);
  });

  test("clamps publisher limits to the hook budget", async () => {
    const pluginManifest = manifest({
      id: "acme.rendered",
      name: "Acme Rendered",
      capabilities: ["catalog:read"],
      hooks: ["product:beforeRender"],
      storage: undefined,
      limits: { cpuMs: 90, wallMs: 5_000 },
    });
    const release = await publish(pluginManifest);
    await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });

    let limits: Parameters<PluginRunner["run"]>[0]["limits"] | undefined;
    await invokePluginHook({
      db,
      storeId,
      hook: "product:beforeRender",
      payload: { product_id: "prod_test" },
      context: { requestId: "req_budget" },
      runner: {
        async run(input) {
          limits = input.limits;
          return { ok: true, value: {} };
        },
      },
      tokenSecret: TOKEN_SECRET,
    });
    expect(limits).toMatchObject({ cpuMs: 20 });
  });

  test("refuses to store a secret without an encryption key", async () => {
    const definition = manifest({
      id: "acme.nokey",
      name: "Acme No Key",
      capabilities: ["settings"],
      hooks: [],
      storage: undefined,
      admin: {
        settings: [
          { name: "api_key", label: "API key", type: "secret" },
        ],
      },
    });
    const release = await publish(definition);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: definition.capabilities,
      trustHash: release.trustHash,
    });
    await expect(
      updatePluginInstallationSettings(db, storeId, installed.id, {
        api_key: "{{SECRET_without_key}}",
      })
    ).rejects.toMatchObject({ type: "unexpected_state" });
  });

  test("saves settings when an existing ciphertext exceeds the plaintext cap", async () => {
    const definition = manifest({
      id: "acme.longsecret",
      name: "Acme Long Secret",
      capabilities: ["settings"],
      hooks: [],
      storage: undefined,
      admin: {
        settings: [
          { name: "api_key", label: "API key", type: "secret" },
          { name: "mode", label: "Mode", type: "string" },
        ],
      },
    });
    const release = await publish(definition);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: definition.capabilities,
      trustHash: release.trustHash,
    });
    const longSecret = "x".repeat(3_500);
    await updatePluginInstallationSettings(
      db,
      storeId,
      installed.id,
      { api_key: longSecret, mode: "live" },
      undefined,
      TOKEN_SECRET
    );

    const updated = await updatePluginInstallationSettings(
      db,
      storeId,
      installed.id,
      { mode: "test" },
      undefined,
      TOKEN_SECRET
    );
    expect(updated.settings.mode).toBe("test");
    expect(updated.settings.api_key).toBe(REDACTED_SETTING_VALUE);

    const [stored] = await db
      .select()
      .from(pluginInstallation)
      .where(eq(pluginInstallation.id, installed.id));
    expect(
      await decryptSecret(TOKEN_SECRET, stored.settings.api_key as string)
    ).toBe(longSecret);
  });

  test("re-encrypts settings under a rotated key", async () => {
    const definition = manifest({
      id: "acme.rotatedsecret",
      name: "Acme Rotated Secret",
      capabilities: ["settings"],
      hooks: [],
      storage: undefined,
      admin: {
        settings: [
          { name: "api_key", label: "API key", type: "secret" },
        ],
      },
    });
    const release = await publish(definition);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: definition.capabilities,
      trustHash: release.trustHash,
    });
    await updatePluginInstallationSettings(
      db,
      storeId,
      installed.id,
      { api_key: "{{SECRET_rotating}}" },
      undefined,
      "old-encryption-key"
    );

    await reencryptPluginInstallationSecrets(
      db,
      storeId,
      installed.id,
      TOKEN_SECRET,
      ["old-encryption-key"]
    );
    const [stored] = await db
      .select()
      .from(pluginInstallation)
      .where(eq(pluginInstallation.id, installed.id));
    expect(
      await decryptSecret(TOKEN_SECRET, stored.settings.api_key as string)
    ).toBe("{{SECRET_rotating}}");
    await expect(
      decryptSecret("old-encryption-key", stored.settings.api_key as string)
    ).rejects.toBeDefined();
  });

  test("lazily encrypts legacy plaintext secrets", async () => {
    const definition = manifest({
      id: "acme.legacysecret",
      name: "Acme Legacy Secret",
      capabilities: ["settings"],
      hooks: [],
      storage: undefined,
      admin: {
        settings: [
          { name: "api_key", label: "API key", type: "secret" },
        ],
      },
    });
    const release = await publish(definition);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: definition.capabilities,
      trustHash: release.trustHash,
    });
    await updatePluginInstallationSettings(db, storeId, installed.id, {
      api_key: "{{SECRET_legacy_plain}}",
    }, undefined, TOKEN_SECRET);

    await reencryptPluginInstallationSecrets(
      db,
      storeId,
      installed.id,
      TOKEN_SECRET
    );
    const [stored] = await db
      .select()
      .from(pluginInstallation)
      .where(eq(pluginInstallation.id, installed.id));
    expect(stored.settings.api_key).toMatch(/^enc:v2:/);
    expect(
      await decryptSecret(TOKEN_SECRET, stored.settings.api_key as string)
    ).toBe("{{SECRET_legacy_plain}}");
  });

  test("requires the release trust hash and a full capability grant", async () => {
    const pluginManifest = manifest();
    const release = await publish(pluginManifest);

    await expect(
      installPluginRelease({
        db,
        storeId,
        releaseId: release.id,
        grantedCapabilities: pluginManifest.capabilities,
        trustHash: "wrong",
      })
    ).rejects.toMatchObject({ type: "conflict" });

    await expect(
      installPluginRelease({
        db,
        storeId,
        releaseId: release.id,
        grantedCapabilities: ["discounts:propose"],
        trustHash: release.trustHash,
      })
    ).rejects.toMatchObject({ type: "invalid_data" });

    await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });

    await expect(
      installPluginRelease({
        db,
        storeId,
        releaseId: release.id,
        grantedCapabilities: pluginManifest.capabilities,
        trustHash: release.trustHash,
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });

  test("validates settings against the manifest schema", async () => {
    const pluginManifest = manifest({
      hooks: [],
      capabilities: ["settings"],
      storage: undefined,
      admin: {
        settings: [
          {
            name: "percent",
            label: "Discount percent",
            type: "number",
            required: true,
            min: 1,
            max: 10,
          },
        ],
      },
    });
    const release = await publish(pluginManifest);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });

    await expect(
      updatePluginInstallationSettings(db, storeId, installed.id, {
        percent: 50,
      })
    ).rejects.toMatchObject({ type: "invalid_data" });
    await expect(
      updatePluginInstallationSettings(db, storeId, installed.id, {
        unknown: true,
      })
    ).rejects.toMatchObject({ type: "invalid_data" });

    const updated = await updatePluginInstallationSettings(
      db,
      storeId,
      installed.id,
      { percent: 5 }
    );
    expect(updated.settings).toEqual({ percent: 5 });
  });

  test("keeps secret settings write-only and out of plugin config", async () => {
    const pluginManifest = manifest({
      capabilities: ["discounts:propose", "settings"],
      storage: undefined,
      admin: {
        settings: [
          {
            name: "api_key",
            label: "API key",
            type: "secret",
            required: true,
          },
          {
            name: "mode",
            label: "Mode",
            type: "select",
            required: true,
            options: [
              { label: "Live", value: "live" },
              { label: "Test", value: "test" },
            ],
          },
        ],
      },
    });
    const release = await publish(pluginManifest);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });

    const updated = await updatePluginInstallationSettings(
      db,
      storeId,
      installed.id,
      { api_key: "sk_live_secret", mode: "live" },
      undefined,
      TOKEN_SECRET
    );
    expect(updated.settings).toEqual({
      api_key: REDACTED_SETTING_VALUE,
      mode: "live",
    });
    expect(
      (await getPluginInstallation(db, storeId, installed.id)).settings
    ).toEqual(updated.settings);
    expect(
      (await listPluginInstallations(db, storeId))[0].settings
    ).toEqual(updated.settings);

    let config: PluginSettings | undefined;
    await invokePluginHook({
      db,
      storeId,
      hook: "cart:calculate",
      payload: {},
      context: { requestId: "req_secret", currency: "usd" },
      runner: {
        async run(input) {
          config = input.invocation.config;
          return { ok: true, value: { adjustments: [] } };
        },
      },
      tokenSecret: TOKEN_SECRET,
    });
    expect(config).toEqual({ mode: "live" });

    // An omitted secret keeps the stored value.
    await updatePluginInstallationSettings(db, storeId, installed.id, {
      mode: "test",
    }, undefined, TOKEN_SECRET);
    // The redacted sentinel cannot overwrite the stored secret either.
    await updatePluginInstallationSettings(db, storeId, installed.id, {
      api_key: REDACTED_SETTING_VALUE,
      mode: "test",
    }, undefined, TOKEN_SECRET);
    const [stored] = await db
      .select()
      .from(pluginInstallation)
      .where(eq(pluginInstallation.id, installed.id));
    expect(stored.settings.mode).toBe("test");
    expect(stored.settings.api_key).toMatch(/^enc:v2:/);
    expect(
      await decryptSecret(TOKEN_SECRET, stored.settings.api_key as string)
    ).toBe("sk_live_secret");

    // An explicit new value rotates the secret.
    await updatePluginInstallationSettings(db, storeId, installed.id, {
      api_key: "sk_live_rotated",
      mode: "test",
    }, undefined, TOKEN_SECRET);
    const [rotated] = await db
      .select()
      .from(pluginInstallation)
      .where(eq(pluginInstallation.id, installed.id));
    expect(rotated.settings.mode).toBe("test");
    expect(rotated.settings.api_key).toMatch(/^enc:v2:/);
    expect(
      await decryptSecret(TOKEN_SECRET, rotated.settings.api_key as string)
    ).toBe("sk_live_rotated");
  });

  test("requires UI capabilities for manifest-declared UI", async () => {
    const withoutUi = manifest({
      hooks: [],
      capabilities: [],
      storage: undefined,
      admin: {
        blocks: [{ type: "text", text: "Hello" }],
      },
    });
    const release = await publish(withoutUi);
    await expect(
      installPluginRelease({
        db,
        storeId,
        releaseId: release.id,
        grantedCapabilities: [],
        trustHash: release.trustHash,
      })
    ).rejects.toMatchObject({
      type: "invalid_data",
      message: expect.stringContaining("admin:ui"),
    });

    const withUi = manifest({
      id: "acme.adminui",
      hooks: [],
      capabilities: ["admin:ui"],
      storage: undefined,
      admin: {
        blocks: [{ type: "text", text: "Hello" }],
      },
    });
    const uiRelease = await publish(withUi);
    const installation = await installPluginRelease({
      db,
      storeId,
      releaseId: uiRelease.id,
      grantedCapabilities: withUi.capabilities,
      trustHash: uiRelease.trustHash,
    });
    expect(installation.grantedCapabilities).toEqual(["admin:ui"]);
  });

  test("requires storefront:action for a manifest-declared form", async () => {
    const formManifest = manifest({
      id: "acme.formnohook",
      hooks: [],
      capabilities: ["storefront:ui"],
      storage: undefined,
      storefront: {
        slots: {
          "cart.footer": [
            {
              type: "form",
              formId: "signup",
              fields: [{ name: "email", label: "Email", type: "email" }],
            },
          ],
        },
      },
    });
    const release = await publish(formManifest);
    await expect(
      installPluginRelease({
        db,
        storeId,
        releaseId: release.id,
        grantedCapabilities: formManifest.capabilities,
        trustHash: release.trustHash,
      })
    ).rejects.toMatchObject({
      type: "invalid_data",
      message: expect.stringContaining("storefront:action"),
    });
  });

  test("caps installations per store", async () => {
    const firstManifest = manifest({
      hooks: [],
      capabilities: [],
      storage: undefined,
    });
    const firstRelease = await publish(firstManifest);
    const now = new Date();
    for (let index = 0; index < 25; index += 1) {
      await db.insert(pluginInstallation).values({
        id: `plinst_limit_${index}`,
        storeId,
        releaseId: firstRelease.id,
        pluginId: `acme.limit${index}`,
        version: "1.0.0",
        status: "active",
        grantedCapabilities: [],
        trustHash: firstRelease.trustHash,
        settings: {},
        createdAt: now,
        updatedAt: now,
      });
    }

    const extraManifest = manifest({
      id: "acme.extra",
      hooks: [],
      capabilities: [],
      storage: undefined,
    });
    const extraRelease = await publish(extraManifest);
    await expect(
      installPluginRelease({
        db,
        storeId,
        releaseId: extraRelease.id,
        grantedCapabilities: extraManifest.capabilities,
        trustHash: extraRelease.trustHash,
      })
    ).rejects.toMatchObject({
      type: "conflict",
      message: expect.stringContaining("at most"),
    });
  });

  test("rejects malformed adjustments from a plugin", async () => {
    const pluginManifest = manifest({
      capabilities: ["discounts:propose"],
      storage: undefined,
    });
    const release = await publish(pluginManifest);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });

    const runner: PluginRunner = {
      async run() {
        return {
          ok: true,
          value: {
            adjustments: [
              {
                kind: "order_discount",
                amount: { currency: "usd", minorUnits: -1 },
              },
            ],
          },
        };
      },
    };

    await expect(
      invokePluginHook({
        db,
        storeId,
        hook: "cart:calculate",
        payload: {},
        context: { requestId: "req_invalid", currency: "usd" },
        runner,
        tokenSecret: TOKEN_SECRET,
        subject: { cartId: "cart_test" },
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const rows = await db
      .select()
      .from(pluginInvocation)
      .where(eq(pluginInvocation.installId, installed.id));
    expect(rows.some((row) => row.errorCode === "INVALID_RESPONSE")).toBe(
      true
    );

    // A zero adjustment is not a harmless no-op: the host's cart adjustment
    // contract requires a positive amount, so the kernel must fail the hook
    // instead of handing the host a value it will reject.
    await expect(
      invokePluginHook({
        db,
        storeId,
        hook: "cart:calculate",
        payload: {},
        context: { requestId: "req_zero", currency: "usd" },
        runner: {
          async run() {
            return {
              ok: true,
              value: {
                adjustments: [
                  {
                    kind: "order_discount",
                    amount: { currency: "usd", minorUnits: 0 },
                  },
                ],
              },
            };
          },
        },
        tokenSecret: TOKEN_SECRET,
      })
    ).rejects.toMatchObject({ type: "conflict" });
  });
});

describe("plugin hook dispatch", () => {
  test("invokes an enabled plugin, records the call and signs the token", async () => {
    const pluginManifest = manifest({
      capabilities: ["discounts:propose"],
      storage: undefined,
    });
    const release = await publish(pluginManifest);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });
    await updatePluginInstallationSettings(db, storeId, installed.id, {
      percent: 5,
    });

    const runner: PluginRunner = {
      async run(input) {
        const claims = await verifyInvocationToken(
          TOKEN_SECRET,
          input.invocation.token
        );
        expect(claims.storeId).toBe(storeId);
        expect(claims.installId).toBe(installed.id);
        expect(claims.pluginId).toBe("acme.loyalty");
        expect(claims.capabilities).toEqual(["discounts:propose"]);
        expect(input.invocation.config).toEqual({ percent: 5 });
        // A discounts-only plugin does not consent to customer ids or
        // merchant line metadata.
        expect(input.invocation.payload).toEqual({
          cart_id: "cart_test",
          items: [{ id: "line_1" }],
        });
        return {
          ok: true,
          value: {
            adjustments: [
              {
                kind: "order_discount",
                code: "LOYALTY",
                amount: { currency: "usd", minorUnits: 100 },
              },
            ],
          },
        };
      },
    };

    const result = await invokePluginHook({
      db,
      storeId,
      hook: "cart:calculate",
      payload: {
        cart_id: "cart_test",
        customer_id: "cus_private",
        items: [{ id: "line_1", metadata: { note: "private" } }],
      },
      context: { requestId: "req_ok", currency: "usd" },
      runner,
      tokenSecret: TOKEN_SECRET,
      subject: { cartId: "cart_test" },
    });

    if (!isPluginHookResultObject(result.value)) {
      throw new Error("expected the cart hook to return an object value");
    }
    const adjustments: PluginHookResultValue = result.value.adjustments;
    expect(adjustments).toHaveLength(1);
    expect(result.errors).toHaveLength(0);

    const rows = await db
      .select()
      .from(pluginInvocation)
      .where(eq(pluginInvocation.installId, installed.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      hook: "cart:calculate",
      status: "ok",
    });
  });

  test("propagates runner infrastructure failures separately from plugin errors", async () => {
    const pluginManifest = manifest({
      capabilities: ["discounts:propose"],
      storage: undefined,
    });
    const release = await publish(pluginManifest);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });

    await expect(
      invokePluginHook({
        db,
        storeId,
        hook: "cart:calculate",
        payload: {},
        context: { requestId: "req_runner_error", currency: "usd" },
        runner: {
          async run() {
            throw new PluginRunnerError(
              "BUNDLE_UNAVAILABLE",
              "bundle missing from R2"
            );
          },
        },
        tokenSecret: TOKEN_SECRET,
      })
    ).rejects.toBeInstanceOf(PluginRunnerError);

    const rows = await db
      .select()
      .from(pluginInvocation)
      .where(eq(pluginInvocation.installId, installed.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "error",
      errorCode: "BUNDLE_UNAVAILABLE",
    });
  });

  test("rejects malformed plugin error responses as invalid responses", async () => {
    const pluginManifest = manifest({
      capabilities: ["discounts:propose"],
      storage: undefined,
    });
    const release = await publish(pluginManifest);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });

    await expect(
      invokePluginHook({
        db,
        storeId,
        hook: "cart:calculate",
        payload: {},
        context: { requestId: "req_malformed_error", currency: "usd" },
        runner: {
          async run() {
            return { ok: false } as never;
          },
        },
        tokenSecret: TOKEN_SECRET,
      })
    ).rejects.toMatchObject({ type: "conflict" });

    const rows = await db
      .select()
      .from(pluginInvocation)
      .where(eq(pluginInvocation.installId, installed.id));
    expect(rows[0]?.errorCode).toBe("INVALID_RESPONSE");
  });

  test("caps the invocation sent into the sandbox", async () => {
    const pluginManifest = manifest({
      capabilities: ["discounts:propose"],
      storage: undefined,
    });
    const release = await publish(pluginManifest);
    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });

    let called = false;
    await expect(
      invokePluginHook({
        db,
        storeId,
        hook: "cart:calculate",
        payload: { data: "x".repeat(512 * 1024) },
        context: { requestId: "req_too_large", currency: "usd" },
        runner: {
          async run() {
            called = true;
            return { ok: true, value: { adjustments: [] } };
          },
        },
        tokenSecret: TOKEN_SECRET,
      })
    ).rejects.toMatchObject({ type: "conflict" });
    expect(called).toBe(false);

    const rows = await db
      .select()
      .from(pluginInvocation)
      .where(eq(pluginInvocation.installId, installed.id));
    expect(rows[0]?.errorCode).toBe("INVOCATION_TOO_LARGE");
  });

  test("combines policy decisions and fails closed only when needed", async () => {
    const gateManifest = parsePluginManifest({
      schemaVersion: 1,
      id: "acme.gate",
      name: "Acme Gate",
      version: "1.0.0",
      runtime: "sandboxed",
      capabilities: ["checkout:validate"],
      hooks: ["checkout:validate"],
    });
    const release = await publish(gateManifest);
    await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: gateManifest.capabilities,
      trustHash: release.trustHash,
    });

    const runner: PluginRunner = {
      async run() {
        return {
          ok: true,
          value: { allow: false, reason: "blocked by test plugin" },
        };
      },
    };

    const result = await invokePluginHook({
      db,
      storeId,
      hook: "checkout:validate",
      payload: {},
      context: { requestId: "req_gate" },
      runner,
      tokenSecret: TOKEN_SECRET,
    });
    expect(result.value).toMatchObject({
      allow: false,
      reason: "blocked by test plugin",
    });
  });

  test("an action hook targets one installation and reports retryable errors", async () => {
    const firstManifest = manifest({
      id: "acme.first",
      name: "Acme First",
      capabilities: ["orders:read"],
      hooks: ["order:created"],
      storage: undefined,
    });
    const secondManifest = manifest({
      id: "acme.second",
      name: "Acme Second",
      capabilities: ["orders:read"],
      hooks: ["order:created"],
      storage: undefined,
    });
    const firstRelease = await publish(firstManifest);
    const first = await installPluginRelease({
      db,
      storeId,
      releaseId: firstRelease.id,
      grantedCapabilities: firstManifest.capabilities,
      trustHash: firstRelease.trustHash,
    });
    const secondRelease = await publish(secondManifest);
    await installPluginRelease({
      db,
      storeId,
      releaseId: secondRelease.id,
      grantedCapabilities: secondManifest.capabilities,
      trustHash: secondRelease.trustHash,
    });

    const runner: PluginRunner = {
      async run(input) {
        expect(input.manifest.id).toBe("acme.first");
        return { ok: true, value: { delivered: true } };
      },
    };

    const targeted = await invokePluginHook({
      db,
      storeId,
      hook: "order:created",
      payload: { order_id: "ord_1" },
      context: { requestId: "req_delivery" },
      runner,
      tokenSecret: TOKEN_SECRET,
      installId: first.id,
    });
    expect(targeted.results).toHaveLength(1);
    expect(targeted.results[0].installId).toBe(first.id);

    // Action hooks use `failure: "retry"`: a failed invocation is reported,
    // not thrown, so the delivery row can retry with backoff.
    const failing = await invokePluginHook({
      db,
      storeId,
      hook: "order:created",
      payload: { order_id: "ord_1" },
      context: { requestId: "req_delivery" },
      runner: {
        async run() {
          return { ok: false, error: { code: "PLUGIN_ERROR" } };
        },
      },
      tokenSecret: TOKEN_SECRET,
      installId: first.id,
    });
    expect(failing.results[0].ok).toBe(false);
    expect(failing.errors).toHaveLength(1);
  });

  test("stops dispatching hooks for marketplace-revoked releases", async () => {
    const pluginManifest = manifest({
      capabilities: ["discounts:propose"],
      storage: undefined,
    });
    const release = await publish(pluginManifest);
    await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trustHash,
    });
    expect(
      await getActivePluginInstallationsForHook(
        db,
        storeId,
        "cart:calculate"
      )
    ).toHaveLength(1);

    await db
      .update(pluginRelease)
      .set({ marketplaceRevokedAt: new Date() })
      .where(eq(pluginRelease.id, release.id));

    expect(
      await getActivePluginInstallationsForHook(
        db,
        storeId,
        "cart:calculate"
      )
    ).toHaveLength(0);

    let called = false;
    await invokePluginHook({
      db,
      storeId,
      hook: "cart:calculate",
      payload: {},
      context: { requestId: "req_marketplace_revoked", currency: "usd" },
      runner: {
        async run() {
          called = true;
          return { ok: true, value: { adjustments: [] } };
        },
      },
      tokenSecret: TOKEN_SECRET,
    });
    expect(called).toBe(false);
  });
});
