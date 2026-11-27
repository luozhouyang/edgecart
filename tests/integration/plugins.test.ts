import { beforeEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";

import {
  pluginAuditLog,
  pluginInstallation,
  pluginInvocation,
  type CommerceDatabase,
} from "../../packages/commerce-core/src/index.ts";
import {
  computePluginTrustHash,
  parsePluginManifest,
  type PluginManifest,
} from "../../packages/plugin-sdk/src/index.ts";
import {
  getActivePluginInstallationsForHook,
  getPluginInstallation,
  getPluginKv,
  installPluginRelease,
  invokePluginHook,
  listPluginInstallations,
  publishPluginRelease,
  putPluginKv,
  setPluginInstallationEnabled,
  uninstallPlugin,
  updatePluginInstallationSettings,
  verifyInvocationToken,
  type PluginRunner,
} from "../../packages/plugin-runtime/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

const TOKEN_SECRET = "test-plugin-token-secret";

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

    expect(release.plugin_id).toBe("acme.loyalty");
    expect(release.trust_hash).toBe(
      await computePluginTrustHash(pluginManifest)
    );

    const installed = await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trust_hash,
      actorId: "user_1",
    });
    expect(installed.status).toBe("active");
    expect(installed.granted_capabilities).toEqual(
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
        trustHash: release.trust_hash,
      })
    ).rejects.toMatchObject({ type: "invalid_data" });

    await installPluginRelease({
      db,
      storeId,
      releaseId: release.id,
      grantedCapabilities: pluginManifest.capabilities,
      trustHash: release.trust_hash,
    });

    await expect(
      installPluginRelease({
        db,
        storeId,
        releaseId: release.id,
        grantedCapabilities: pluginManifest.capabilities,
        trustHash: release.trust_hash,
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
      trustHash: release.trust_hash,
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

  test("caps installations per store", async () => {
    const firstManifest = manifest();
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
        trustHash: firstRelease.trust_hash,
        settings: {},
        createdAt: now,
        updatedAt: now,
      });
    }

    const extraManifest = manifest({ id: "acme.extra" });
    const extraRelease = await publish(extraManifest);
    await expect(
      installPluginRelease({
        db,
        storeId,
        releaseId: extraRelease.id,
        grantedCapabilities: extraManifest.capabilities,
        trustHash: extraRelease.trust_hash,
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
      trustHash: release.trust_hash,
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
      trustHash: release.trust_hash,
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
      payload: { cart_id: "cart_test" },
      context: { requestId: "req_ok", currency: "usd" },
      runner,
      tokenSecret: TOKEN_SECRET,
      subject: { cartId: "cart_test" },
    });

    expect((result.value as { adjustments: unknown[] }).adjustments).toHaveLength(1);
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
      trustHash: release.trust_hash,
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
      trustHash: firstRelease.trust_hash,
    });
    const secondRelease = await publish(secondManifest);
    await installPluginRelease({
      db,
      storeId,
      releaseId: secondRelease.id,
      grantedCapabilities: secondManifest.capabilities,
      trustHash: secondRelease.trust_hash,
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
});
