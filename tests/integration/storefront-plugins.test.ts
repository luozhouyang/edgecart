import { beforeEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";

import app from "../../apps/edgecart/src/server/app.ts";
import {
  resolveStorefrontConfig,
  storeMember,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import { pluginInstallation, pluginRelease } from "../../packages/commerce-core/src/index.ts";
import type { Block } from "../../packages/plugin-blocks/src/index.ts";
import {
  computePluginTrustHash,
  parsePluginManifest,
  type PluginManifest,
  type PluginSettingsValue,
} from "../../packages/plugin-sdk/src/index.ts";
import {
  installPluginRelease,
  publishPluginRelease,
  setPluginInstallationEnabled,
  type StorefrontActionInvocationInput,
  type StorefrontActionRpcResult,
} from "../../packages/plugin-runtime/src/index.ts";
import { router as storefrontPluginsRouter } from "../../apps/edgecart/src/server/storefront-plugins.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

// The app Worker mounts this router in `server/app.ts`; the test file wires it
// to the real app so middleware, error mapping and headers are exercised.
app.route("/", storefrontPluginsRouter);

const BASE_URL = "http://localhost";
const KEY_HEADER = "x-publishable-api-key";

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
    id: "acme.reviews",
    name: "Acme Reviews",
    version: "1.0.0",
    runtime: "sandboxed",
    capabilities: ["storefront:ui"],
    hooks: ["storefront:slot", "storefront:action"],
    storefront: {
      slots: {
        "product.detail.below": [
          { type: "heading", text: "Reviews", level: 2 },
          { type: "text", text: "Reviewed by real buyers." },
        ],
        "cart.footer": [
          {
            type: "form",
            formId: "feedback",
            title: "Feedback",
            successMessage: "Thanks!",
            fields: [
              {
                name: "message",
                label: "Message",
                type: "text",
                required: true,
              },
              {
                name: "rating",
                label: "Rating",
                type: "number",
                required: true,
              },
            ],
          },
        ],
      },
    },
    ...overrides,
  });
}

let db: CommerceDatabase;
let storeId = "";
let key = "";

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;
  await db.insert(storeMember).values({
    id: "stmem_plugins",
    storeId,
    userId: "user_owner",
    role: "owner",
  });
  const config = await resolveStorefrontConfig(db);
  key = config.publishableKey!;
  expect(key).toMatch(/^pk_/);
});

async function installManifest(
  definition: PluginManifest
): Promise<{ releaseId: string; installId: string }> {
  const bundle = "export default { fetch() { return new Response('ok'); } };";
  const release = await publishPluginRelease({
    db,
    manifest: definition,
    bundleKey: `bundles/${definition.id}/${definition.version}.js`,
    bundleHash: await sha256Hex(bundle),
  });
  const installation = await installPluginRelease({
    db,
    storeId,
    releaseId: release.id,
    grantedCapabilities: definition.capabilities,
    trustHash: await computePluginTrustHash(definition),
  });
  return { releaseId: release.id, installId: installation.id };
}

/**
 * Simulates a legacy row that predates install-time storefront validation.
 * The storefront endpoint must still skip it instead of failing every slot.
 */
async function installLegacyManifest(
  definition: PluginManifest,
  installId: string
): Promise<void> {
  const bundle = "export default { fetch() { return new Response('ok'); } };";
  const release = await publishPluginRelease({
    db,
    manifest: definition,
    bundleKey: `bundles/${definition.id}/${definition.version}.js`,
    bundleHash: await sha256Hex(bundle),
  });
  await db.insert(pluginInstallation).values({
    id: installId,
    storeId,
    releaseId: release.id,
    pluginId: definition.id,
    version: definition.version,
    status: "active",
    grantedCapabilities: definition.capabilities,
    trustHash: release.trustHash,
    settings: {},
  });
}

async function getUi(path: string): Promise<Response> {
  return await app.request(`${BASE_URL}${path}`, {
    headers: { [KEY_HEADER]: key },
  });
}

interface UiBody {
  plugins: {
    installId: string;
    pluginId: string;
    version: string;
    slots: Record<string, Block[]>;
  }[];
}

describe("GET /api/store/plugins/ui", () => {
  test("returns manifest slots with a public, key-varied cache", async () => {
    const { installId } = await installManifest(manifest());

    const response = await getUi(
      "/api/store/plugins/ui?slot=product.detail.below"
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(
      "private, max-age=30"
    );
    expect(response.headers.get("Vary")).toBe("x-publishable-api-key, Origin");

    const body = (await response.json()) as UiBody;
    expect(body.plugins).toHaveLength(1);
    expect(body.plugins[0]).toMatchObject({
      installId: installId,
      pluginId: "acme.reviews",
      version: "1.0.0",
    });
    expect(Object.keys(body.plugins[0].slots)).toEqual([
      "product.detail.below",
    ]);
    expect(body.plugins[0].slots["product.detail.below"]).toEqual([
      { type: "heading", text: "Reviews", level: 2 },
      { type: "text", text: "Reviewed by real buyers." },
    ]);
  });

  test("returns all declared slots and an empty set for unused slots", async () => {
    await installManifest(manifest());

    const all = await getUi("/api/store/plugins/ui");
    const allBody = (await all.json()) as UiBody;
    expect(Object.keys(allBody.plugins[0].slots).sort()).toEqual([
      "cart.footer",
      "product.detail.below",
    ]);

    const unused = await getUi(
      "/api/store/plugins/ui?slot=checkout.beforeSubmit"
    );
    expect(((await unused.json()) as UiBody).plugins).toEqual([]);
  });

  test("rejects an unknown slot name", async () => {
    const response = await getUi(
      "/api/store/plugins/ui?slot=host.everywhere"
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { type: string }).type).toBe(
      "invalid_data"
    );
  });

  test("requires a publishable key", async () => {
    const response = await app.request(
      `${BASE_URL}/api/store/plugins/ui`
    );
    expect(response.status).toBe(401);
  });

  test("excludes disabled, yanked and marketplace-revoked releases", async () => {
    const { installId, releaseId } = await installManifest(manifest());

    await setPluginInstallationEnabled(db, storeId, installId, false);
    let body = (await (
      await getUi("/api/store/plugins/ui?slot=product.detail.below")
    ).json()) as UiBody;
    expect(body.plugins).toEqual([]);

    await setPluginInstallationEnabled(db, storeId, installId, true);
    await db
      .update(pluginRelease)
      .set({ yankedAt: new Date() })
      .where(eq(pluginRelease.id, releaseId));
    body = (await (
      await getUi("/api/store/plugins/ui?slot=product.detail.below")
    ).json()) as UiBody;
    expect(body.plugins).toEqual([]);

    // A historical marketplace revocation is a separate fence; it must hide
    // the release even when the local yank flag is cleared.
    await db
      .update(pluginRelease)
      .set({ yankedAt: null, marketplaceRevokedAt: new Date() })
      .where(eq(pluginRelease.id, releaseId));
    body = (await (
      await getUi("/api/store/plugins/ui?slot=product.detail.below")
    ).json()) as UiBody;
    expect(body.plugins).toEqual([]);
  });

  test("skips invalid and slot-less manifests without failing the rest", async () => {
    await installManifest(manifest());
    // The storefront parser must skip a legacy row whose manifest declares an
    // unsafe iframe instead of failing the whole slot. New installs of this
    // manifest are rejected by install-time validation.
    await installLegacyManifest(
      manifest({
        id: "acme.broken",
        name: "Acme Broken",
        storefront: {
          slots: {
            "cart.footer": [
              {
                type: "iframe",
                src: "javascript:alert(1)",
                title: "Broken",
              },
            ],
          },
        },
      }),
      "plinst_legacy_broken"
    );
    await installManifest(
      manifest({
        id: "acme.plain",
        name: "Acme Plain",
        storefront: {},
      })
    );

    const response = await getUi(
      "/api/store/plugins/ui?slot=product.detail.below"
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as UiBody;
    expect(body.plugins.map((plugin) => plugin.pluginId)).toEqual([
      "acme.reviews",
    ]);
  });
});

interface FormBody {
  type: string;
  message: string;
  code?: string;
}

type KernelCall = StorefrontActionInvocationInput;

type FakeKernel = Env["PLUGIN_KERNEL"] & { calls: KernelCall[] };

function fakeKernel(
  respond: (call: KernelCall) => StorefrontActionRpcResult
): FakeKernel {
  const calls: KernelCall[] = [];
  const kernel: {
    calls: KernelCall[];
    invokeStorefrontAction(
      call: KernelCall
    ): Promise<StorefrontActionRpcResult>;
  } = {
    calls,
    async invokeStorefrontAction(call) {
      calls.push(call);
      return respond(call);
    },
  };
  // The app only calls `invokeStorefrontAction`; the rest of the Service
  // surface is never exercised by this test double.
  return kernel as FakeKernel;
}

async function postForm(
  installId: string,
  formId: string,
  values: PluginSettingsValue | undefined,
  bindings: Partial<Env> = {},
  rawBody?: string
): Promise<Response> {
  return await app.request(
    `${BASE_URL}/api/store/plugins/forms/${installId}/${formId}`,
    {
      method: "POST",
      headers: {
        [KEY_HEADER]: key,
        "Content-Type": "application/json",
      },
      body: rawBody ?? JSON.stringify({ values }),
    },
    bindings as Env
  );
}

describe("POST /api/store/plugins/forms/:installId/:formId", () => {
  test("rejects a valid submission when the kernel is not configured", async () => {
    const { installId } = await installManifest(manifest());

    const response = await postForm(installId, "feedback", {
      message: "Great",
      rating: 5,
    });

    expect(response.status).toBe(400);
    const body = (await response.json()) as FormBody;
    expect(body.type).toBe("not_allowed");
    expect(body.message).toBe("Plugin kernel is not configured");
  });

  test("rejects invalid values before reaching the kernel", async () => {
    const { installId } = await installManifest(manifest());
    const kernel = fakeKernel(() => {
      throw new Error("kernel must not be called");
    });

    const missing = await postForm(
      installId,
      "feedback",
      { rating: 5 },
      { PLUGIN_KERNEL: kernel }
    );
    expect(missing.status).toBe(400);
    const missingBody = (await missing.json()) as FormBody;
    expect(missingBody.type).toBe("invalid_data");
    expect(missingBody.code).toBe("plugin_form_invalid");
    expect(missingBody.message).toContain("Message is required");

    const unknownField = await postForm(
      installId,
      "feedback",
      { message: "Hi", rating: 5, admin: true },
      { PLUGIN_KERNEL: kernel }
    );
    expect(unknownField.status).toBe(400);

    const wrongType = await postForm(
      installId,
      "feedback",
      { message: "Hi", rating: "five" },
      { PLUGIN_KERNEL: kernel }
    );
    expect(wrongType.status).toBe(400);

    expect(kernel.calls).toHaveLength(0);
  });

  test("rejects values over the 16KB budget", async () => {
    const { installId } = await installManifest(manifest());

    const response = await postForm(installId, "feedback", {
      message: "x".repeat(20_000),
      rating: 5,
    });

    expect(response.status).toBe(400);
    expect(((await response.json()) as FormBody).type).toBe(
      "invalid_data"
    );
  });

  test("returns 404 for an unknown installation or form", async () => {
    const { installId } = await installManifest(manifest());

    const unknownInstall = await postForm("plin_missing", "feedback", {
      message: "Hi",
      rating: 5,
    });
    expect(unknownInstall.status).toBe(404);

    const unknownForm = await postForm(installId, "missing", {
      message: "Hi",
      rating: 5,
    });
    expect(unknownForm.status).toBe(404);
  });

  test("rejects a body without an object values field", async () => {
    const { installId } = await installManifest(manifest());

    const response = await postForm(
      installId,
      "feedback",
      undefined,
      {},
      JSON.stringify({ values: [1, 2] })
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as FormBody).type).toBe(
      "invalid_data"
    );
  });

  test("invokes the sandboxed plugin and returns its value", async () => {
    const { installId } = await installManifest(manifest());
    const kernel = fakeKernel(() => ({
      status: "ok",
      valueJson: JSON.stringify({ accepted: true, ticket: "T-1" }),
    }));

    const response = await postForm(
      installId,
      "feedback",
      { message: "Great", rating: 5 },
      { PLUGIN_KERNEL: kernel }
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      result: { accepted: true, ticket: "T-1" },
    });
    expect(kernel.calls).toHaveLength(1);
    expect(kernel.calls[0]).toMatchObject({
      storeId,
      installId,
      payload: {
        form_id: "feedback",
        values: { message: "Great", rating: 5 },
      },
      context: { actor: { type: "customer" } },
    });
  });

  test("turns a plugin rejection into a safe 400", async () => {
    const { installId } = await installManifest(manifest());
    const kernel = fakeKernel(() => ({
      status: "ok",
      valueJson: JSON.stringify({ ok: false, message: "Orders are paused" }),
    }));

    const response = await postForm(
      installId,
      "feedback",
      { message: "Great", rating: 5 },
      { PLUGIN_KERNEL: kernel }
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as FormBody;
    expect(body.type).toBe("invalid_data");
    expect(body.code).toBe("plugin_form_rejected");
    expect(body.message).toBe("Orders are paused");
  });

  test("does not leak plugin runner errors", async () => {
    const { installId } = await installManifest(manifest());
    const kernel = fakeKernel(() => {
      throw new Error("secret internals: stack trace");
    });

    const response = await postForm(
      installId,
      "feedback",
      { message: "Great", rating: 5 },
      { PLUGIN_KERNEL: kernel }
    );

    expect(response.status).toBe(400);
    const body = (await response.json()) as FormBody;
    expect(body.message).toBe("Plugin form submission failed");
    expect(JSON.stringify(body)).not.toContain("secret internals");
  });
});
