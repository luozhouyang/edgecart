import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import app from "../../apps/edgecart/src/server/app.ts";
import type { CommerceDatabase, PluginPublisherDTO } from "../../packages/commerce-core/src/index.ts";
import {
  parsePluginManifest,
  type PluginManifest,
} from "../../packages/plugin-sdk/src/index.ts";
import {
  installPluginRelease,
  publishPluginRelease,
  type AdminInteractionRpcInput,
} from "../../packages/plugin-runtime/src/index.ts";
import type {
  AdminBlockResponse,
  AdminInteraction,
} from "../../packages/plugin-blocks/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";
import type { MetadataValue } from "../../packages/commerce/src/index.ts";

const PASSWORD = "{{SECRET_eadminhttp}}";
const OWNER_EMAIL = "plugin-admin-owner@example.com";

let cookie = "";
let storeId = "";
let db: CommerceDatabase;
let installId = "";

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function signUpAndSignIn(email: string): Promise<string> {
  const origin = "http://localhost:3000";
  const signUp = await app.request("http://localhost/api/auth/sign-up/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
    },
    body: JSON.stringify({ email, password: PASSWORD, name: email }),
  });
  if (signUp.status !== 200) {
    throw new Error(`sign-up failed: ${await signUp.text()}`);
  }
  await env.DB.prepare("update user set email_verified = 1 where email = ?")
    .bind(email)
    .run();
  const signIn = await app.request("http://localhost/api/auth/sign-in/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (signIn.status !== 200) {
    throw new Error(`sign-in failed: ${await signIn.text()}`);
  }
  const match = (signIn.headers.get("set-cookie") ?? "").match(
    /better-auth\.session_token=[^;]+/
  );
  if (!match) throw new Error("no session cookie issued");
  return match[0];
}

function manifest(): PluginManifest {
  return parsePluginManifest({
    schemaVersion: 1,
    id: "acme.httpconsole",
    name: "Acme HTTP Console",
    version: "1.0.0",
    runtime: "sandboxed",
    capabilities: ["admin:ui"],
    hooks: ["admin:interaction"],
    admin: {
      pages: [
        { path: "overview", label: "Overview" },
        { path: "jobs", label: "Jobs" },
      ],
    },
  });
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  db = seeded.db;
  storeId = seeded.storeId;

  cookie = await signUpAndSignIn(OWNER_EMAIL);
  await env.DB.prepare(
    "insert into store_member (id, store_id, user_id, role) values ('stmem_plugin_admin', ?, (select id from user where email = ?), 'owner')"
  )
    .bind(storeId, OWNER_EMAIL)
    .run();

  const definition = manifest();
  const release = await publishPluginRelease({
    db,
    manifest: definition,
    bundleKey: `bundles/${definition.id}/${definition.version}.js`,
    bundleHash: await sha256Hex("bundle"),
  });
  const installation = await installPluginRelease({
    db,
    storeId,
    releaseId: release.id,
    grantedCapabilities: definition.capabilities,
    trustHash: release.trust_hash,
  });
  installId = installation.id;
});

type KernelCall = AdminInteractionRpcInput & { interaction: AdminInteraction };

interface FakeKernel {
  calls: KernelCall[];
  invokeAdminInteraction(input: AdminInteractionRpcInput): Promise<string>;
}

function fakeKernel(): FakeKernel {
  const calls: KernelCall[] = [];
  return {
    calls,
    async invokeAdminInteraction(input) {
      // The route serializes the validated interaction; the kernel parses it,
      // so the fake records the parsed form for assertions.
      const interaction: AdminInteraction = JSON.parse(input.interactionJson);
      calls.push({ ...input, interaction });
      const response: AdminBlockResponse = {
        blocks: [{ type: "header", text: "Console" }],
        toast: { type: "success", message: "Loaded" },
      };
      return JSON.stringify(response);
    },
  };
}

function bindings(
  kernel: FakeKernel,
  platformAdminEmails?: string
): Env {
  return {
    ...env,
    // The app only calls `invokeAdminInteraction`; the rest of the kernel
    // Service surface is never exercised by this test double.
    PLUGIN_KERNEL: kernel as never,
    ...(platformAdminEmails === undefined
      ? {}
      : { PLATFORM_ADMIN_EMAILS: platformAdminEmails }),
  };
}

async function postAdmin(
  path: string,
  body: MetadataValue,
  options: {
    kernel?: FakeKernel;
    cookie?: string;
    origin?: string;
    rawBody?: string;
  } = {}
): Promise<Response> {
  const headers = new Headers({
    "Content-Type": "application/json",
    cookie: options.cookie ?? cookie,
    "x-store-id": storeId,
  });
  if (options.origin) headers.set("Origin", options.origin);
  return await app.request(
    `http://localhost/api${path}`,
    {
      method: "POST",
      headers,
      body:
        options.rawBody ??
        (typeof body === "string" ? body : JSON.stringify(body)),
    },
    bindings(options.kernel ?? fakeKernel())
  );
}

describe("plugin admin console HTTP API", () => {
  test("requires a session and store admin", async () => {
    const anonymous = await app.request(
      `http://localhost/api/plugins/installs/${installId}/admin/page`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-store-id": storeId,
        },
        body: JSON.stringify({ type: "page_load", page: "overview" }),
      },
      bindings(fakeKernel())
    );
    expect(anonymous.status).toBe(401);
  });

  test("loads a declared page through the kernel with no-store", async () => {
    const kernel = fakeKernel();
    const response = await postAdmin(
      `/plugins/installs/${installId}/admin/page`,
      {
        type: "page_load",
        page: "overview",
        query: { cursor: "next", sort: "created_at", direction: "desc" },
      },
      { kernel }
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as {
      plugin_admin: AdminBlockResponse;
    };
    expect(body.plugin_admin.blocks).toHaveLength(1);
    expect(body.plugin_admin.toast).toEqual({
      type: "success",
      message: "Loaded",
    });
    expect(kernel.calls).toHaveLength(1);
    expect(kernel.calls[0]).toMatchObject({
      storeId,
      installId,
      interaction: {
        type: "page_load",
        page: "overview",
        query: { cursor: "next" },
      },
    });
  });

  test("dispatches block actions and form submissions", async () => {
    const kernel = fakeKernel();
    const action = await postAdmin(
      `/plugins/installs/${installId}/admin/action`,
      {
        type: "block_action",
        page: "jobs",
        action_id: "retry",
        block_id: "jobs",
        value: { job_id: "job_1" },
      },
      { kernel }
    );
    expect(action.status).toBe(200);
    expect(kernel.calls[0]).toMatchObject({
      interaction: {
        type: "block_action",
        action_id: "retry",
        block_id: "jobs",
        value: { job_id: "job_1" },
      },
    });

    const form = await postAdmin(
      `/plugins/installs/${installId}/admin/action`,
      {
        type: "form_submit",
        page: "jobs",
        action_id: "save",
        values: { limit: 10 },
      },
      { kernel }
    );
    expect(form.status).toBe(200);
    expect(kernel.calls[1]).toMatchObject({
      interaction: {
        type: "form_submit",
        action_id: "save",
        values: { limit: 10 },
      },
    });
  });

  test("rejects wrong interaction types, unknown fields and oversize bodies", async () => {
    const kernel = fakeKernel();
    const wrongEndpoint = await postAdmin(
      `/plugins/installs/${installId}/admin/action`,
      { type: "page_load", page: "overview" },
      { kernel }
    );
    expect(wrongEndpoint.status).toBe(400);

    const wrongType = await postAdmin(
      `/plugins/installs/${installId}/admin/page`,
      { type: "block_action", page: "overview", action_id: "x" },
      { kernel }
    );
    expect(wrongType.status).toBe(400);

    const unknownField = await postAdmin(
      `/plugins/installs/${installId}/admin/page`,
      { type: "page_load", page: "overview", script: "x" },
      { kernel }
    );
    expect(unknownField.status).toBe(400);

    const oversized = await postAdmin(
      `/plugins/installs/${installId}/admin/page`,
      { type: "page_load", page: "overview", query: { cursor: "x".repeat(70_000) } },
      {
        kernel,
        rawBody: JSON.stringify({
          type: "page_load",
          page: "overview",
          query: { cursor: "x".repeat(70_000) },
        }),
      }
    );
    expect(oversized.status).toBe(400);
    expect(kernel.calls).toHaveLength(0);
  });

  test("rejects a cookie-authenticated request from another origin", async () => {
    const kernel = fakeKernel();
    const response = await postAdmin(
      `/plugins/installs/${installId}/admin/page`,
      { type: "page_load", page: "overview" },
      { kernel, origin: "https://evil.example" }
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("csrf_origin_rejected");
    expect(kernel.calls).toHaveLength(0);
  });

  test("maps a kernel configuration error without leaking internals", async () => {
    const response = await app.request(
      `http://localhost/api/plugins/installs/${installId}/admin/page`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          cookie,
          "x-store-id": storeId,
        },
        body: JSON.stringify({ type: "page_load", page: "overview" }),
      },
      {
        ...env,
        PLUGIN_KERNEL: undefined,
      }
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { type: string; message: string };
    expect(body.type).toBe("not_allowed");
    expect(body.message).toBe("Plugin kernel is not configured");
  });

  test("requires an explicit platform-admin allowlist for registry routes", async () => {
    const denied = await app.request(
      "http://localhost/api/plugin-registry/publishers",
      { headers: { cookie, "x-store-id": storeId } },
      bindings(fakeKernel())
    );
    expect(denied.status).toBe(403);
    const deniedBody = (await denied.json()) as { code?: string };
    expect(deniedBody.code).toBe("platform_admin_required");

    const allowed = await app.request(
      "http://localhost/api/plugin-registry/publishers",
      { headers: { cookie, "x-store-id": storeId } },
      bindings(fakeKernel(), OWNER_EMAIL)
    );
    expect(allowed.status).toBe(200);
    const body = (await allowed.json()) as { publishers: PluginPublisherDTO[] };
    expect(body.publishers).toEqual([]);
  });
});
