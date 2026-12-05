import { beforeEach, describe, expect, test } from "vitest";
import { env } from "cloudflare:workers";

import app from "../../apps/edgecart/src/server/app.ts";
import type {
  PluginInstallationRpc,
  PluginReleaseRpc,
} from "../../packages/plugin-runtime/src/index.ts";
import { resetDatabase, seedPricedVariant } from "./helpers";

const PASSWORD = "{{SECRET_pluginhttp}}";
const OWNER_EMAIL = "plugins-http-owner@example.com";

let cookie = "";
let storeId = "";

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

function release(
  id: string,
  pluginId: string,
  source: "local" | "marketplace"
): PluginReleaseRpc {
  return {
    id,
    pluginId,
    version: "1.0.0",
    manifest: {} as never,
    trustHash: "a".repeat(64),
    manifestHash: "b".repeat(64),
    source,
    bundleKey: `bundles/${pluginId}.js`,
    bundleHash: "c".repeat(64),
    signature: null,
    publisherId: null,
    reviewStatus: "approved",
    publishedAt: new Date().toISOString(),
    yankedAt: null,
    marketplaceOrigin:
      source === "marketplace" ? "https://marketplace.test" : null,
    marketplaceReleaseId: source === "marketplace" ? `mrel_${id}` : null,
    marketplaceListingId: null,
    marketplacePublisherId: null,
    marketplacePublisherNamespace: null,
    marketplaceAttestation: null,
    marketplaceAttestationKid: null,
    marketplaceAttestationSignature: null,
    marketplacePublishedAt: null,
    marketplaceRevokedAt: null,
    marketplaceRevocationSeq: null,
    yankSource: null,
    yankReason: null,
  };
}

function installation(
  id: string,
  releaseId: string,
  pluginId: string
): PluginInstallationRpc {
  return {
    id,
    storeId,
    releaseId,
    pluginId,
    version: "1.0.0",
    status: "active",
    channel: "stable",
    grantedCapabilities: [],
    trustHash: "a".repeat(64),
    settings: {},
    installedBy: null,
    lastError: null,
    disabledAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function fakeKernel(input: {
  releases: PluginReleaseRpc[];
  installs: PluginInstallationRpc[];
  onInstall?: (args: { releaseId: string }) => void;
}) {
  return {
    async listReleases() {
      return input.releases;
    },
    async listInstalls() {
      return input.installs;
    },
    async getRelease(releaseId: string) {
      const found = input.releases.find((entry) => entry.id === releaseId);
      if (!found) throw new Error("release not found");
      return found;
    },
    async install(args: { releaseId: string }) {
      input.onInstall?.(args);
      return installation("plinst_new", args.releaseId, "local.plugin");
    },
  };
}

function bindings(kernel: unknown): Env {
  return { ...env, PLUGIN_KERNEL: kernel } as unknown as Env;
}

async function request(
  path: string,
  init: RequestInit = {},
  kernel?: unknown
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-store-id", storeId);
  headers.set("Origin", "http://localhost:3000");
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return await app.request(
    `http://localhost/api${path}`,
    { ...init, headers },
    bindings(kernel)
  );
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  storeId = seeded.storeId;
  cookie = await signUpAndSignIn(OWNER_EMAIL);
  await env.DB.prepare(
    "insert into store_member (id, store_id, user_id, role) values ('stmem_plugins_http', ?, (select id from user where email = ?), 'owner')"
  )
    .bind(storeId, OWNER_EMAIL)
    .run();
});

describe("generic plugin catalog", () => {
  test("hides uninstalled marketplace releases but keeps installed ones", async () => {
    const local = release("plrel_local", "local.plugin", "local");
    const uninstalledMarketplace = release(
      "plrel_mp_new",
      "acme.new",
      "marketplace"
    );
    const installedMarketplace = release(
      "plrel_mp_installed",
      "acme.installed",
      "marketplace"
    );
    const kernel = fakeKernel({
      releases: [local, uninstalledMarketplace, installedMarketplace],
      installs: [
        installation("plinst_mp", installedMarketplace.id, "acme.installed"),
      ],
    });

    const response = await request("/plugins", {}, kernel);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { pluginReleases: PluginReleaseRpc[] };
    expect(body.pluginReleases.map((entry) => entry.id).sort()).toEqual(
      ["plrel_local", "plrel_mp_installed"].sort()
    );
  });
});

describe("generic plugin install route", () => {
  test("rejects installing a marketplace release through the generic flow", async () => {
    const marketplaceRelease = release(
      "plrel_mp_install",
      "acme.marketplace",
      "marketplace"
    );
    let installCalls = 0;
    const kernel = fakeKernel({
      releases: [marketplaceRelease],
      installs: [],
      onInstall: () => {
        installCalls += 1;
      },
    });

    const response = await request(
      "/plugins/installs",
      {
        method: "POST",
        body: JSON.stringify({
          releaseId: marketplaceRelease.id,
          trustHash: marketplaceRelease.trustHash,
          grantedCapabilities: [],
        }),
      },
      kernel
    );

    expect(response.status).toBe(409);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("marketplace_install_requires_marketplace");
    expect(installCalls).toBe(0);
  });

  test("still installs a local release through the generic flow", async () => {
    const local = release("plrel_local_install", "local.plugin", "local");
    let installCalls = 0;
    const kernel = fakeKernel({
      releases: [local],
      installs: [],
      onInstall: () => {
        installCalls += 1;
      },
    });

    const response = await request(
      "/plugins/installs",
      {
        method: "POST",
        body: JSON.stringify({
          releaseId: local.id,
          trustHash: local.trustHash,
          grantedCapabilities: [],
        }),
      },
      kernel
    );

    expect(response.status).toBe(201);
    expect(installCalls).toBe(1);
  });
});
