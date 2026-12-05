import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { zipSync } from "fflate";
import { beforeEach, describe, expect, test } from "vitest";

import app from "../../apps/edgecart/src/server/app.ts";
import { themePreviewSecret } from "../../apps/edgecart/src/server/bindings.ts";
import { auditLog, store } from "../../packages/commerce/src/index.ts";
import { verifyThemePreviewToken } from "../../packages/theme-runtime/src/index.ts";
import { addStoreMember, signUpAndSignIn } from "./auth-helpers";
import {
  resetDatabase,
  seedPaymentCollection,
  testDb,
} from "./helpers";

const OWNER_EMAIL = "theme-admin-http@example.com";
const encoder = new TextEncoder();

let cookie = "";
let storeId = "";

interface UploadedRelease {
  id: string;
  storeId: string;
  themeId: string;
  version: string;
}

interface UploadedInstallation {
  id: string;
  storeId: string;
  releaseId: string;
  themeId: string;
  status: string;
}

function themeManifest(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    kind: "theme",
    id: "acme.http",
    name: "Acme HTTP",
    version: "1.0.0",
    engines: { edgecart: "^0.1.0" },
    runtime: "declarative",
    capabilities: [],
    allowedHosts: [],
    settings: [],
    templates: ["index"],
    slots: [],
    assets: { css: "assets/theme.css", js: null },
    ...overrides,
  };
}

function themeZip(
  manifestOverrides: Record<string, unknown> = {},
  sections: Array<{
    id: string;
    type: string;
    settings?: Record<string, unknown>;
  }> = [
    { id: "hero", type: "hero", settings: { heading: "Uploaded" } },
    {
      id: "slot",
      type: "plugin-slot",
      settings: { slot: "theme.home.after" },
    },
  ],
  extraFiles: Record<string, Uint8Array> = {}
): Uint8Array {
  return zipSync({
    "theme.json": encoder.encode(
      JSON.stringify(themeManifest(manifestOverrides))
    ),
    "templates/index.json": encoder.encode(
      JSON.stringify({ key: "index", sections })
    ),
    "assets/theme.css": encoder.encode("body{color:#111}"),
    ...extraFiles,
  });
}

async function request(
  path: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  headers.set("x-store-id", storeId);
  return await app.request(`http://localhost/api${path}`, {
    ...init,
    headers,
  });
}

async function upload(
  bytes: Uint8Array
): Promise<Response> {
  const headers = new Headers({
    cookie,
    "x-store-id": storeId,
    "Content-Type": "application/zip",
  });
  return await app.request("http://localhost/api/themes/upload", {
    method: "POST",
    headers,
    body: bytes.buffer as ArrayBuffer,
  });
}

async function uploadInstallAndConsent(): Promise<{
  release: UploadedRelease;
  installation: UploadedInstallation;
}> {
  const uploaded = await upload(themeZip());
  expect(uploaded.status).toBe(201);
  const { release } = (await uploaded.json()) as {
    release: UploadedRelease;
  };

  const installed = await request(`/themes/${release.id}/install`, {
    method: "POST",
  });
  expect(installed.status).toBe(201);
  const { installation } = (await installed.json()) as {
    installation: UploadedInstallation;
  };

  const consented = await request(`/themes/${installation.id}/consent`, {
    method: "POST",
  });
  expect(consented.status).toBe(200);

  return { release, installation };
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPaymentCollection();
  storeId = seeded.storeId;
  cookie = await signUpAndSignIn(OWNER_EMAIL);
  await addStoreMember(storeId, OWNER_EMAIL, "owner");
});

describe("admin theme HTTP API", () => {
  test("uploads, installs, consents and activates a theme", async () => {
    const { release, installation } = await uploadInstallAndConsent();
    expect(release.themeId).toBe("acme.http");
    expect(release.storeId).toBe(storeId);
    expect(installation.status).toBe("pending_consent");
    expect(installation.releaseId).toBe(release.id);

    const activated = await request(
      `/themes/${installation.id}/activate`,
      { method: "POST" }
    );
    expect(activated.status).toBe(200);
    expect(await activated.json()).toEqual({ ok: true });

    const [activationAudit] = await testDb()
      .select()
      .from(auditLog)
      .where(eq(auditLog.path, `/api/themes/${installation.id}/activate`))
      .limit(1);
    expect(activationAudit?.resource).toBe("themes");
    expect(activationAudit?.resourceId).toBe(installation.id);

    const list = await request("/themes");
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      builtin: { id: string; name: string; version: string };
      releases: UploadedRelease[];
      installations: UploadedInstallation[];
      activeInstallationId: string | null;
    };
    expect(body.builtin.id).toBe("edgecart.baseline");
    expect(body.releases).toHaveLength(1);
    expect(body.releases[0]).toMatchObject({
      id: release.id,
      themeId: "acme.http",
      storeId,
    });
    expect(body.installations[0]).toMatchObject({
      id: installation.id,
      status: "active",
    });
    expect(body.activeInstallationId).toBe(installation.id);
    expect(
      (body.releases[0] as unknown as Record<string, unknown>).theme_id
    ).toBeUndefined();

    const storefront = await app.request(
      "http://localhost/api/storefront/theme"
    );
    expect(storefront.status).toBe(200);
    expect(storefront.headers.get("cache-control")).toBe("no-store");
    const theme = (await storefront.json()) as {
      source: string;
      themeId: string;
      releaseId: string;
      installationId: string;
      assetBaseUrl: string;
      templates: Record<string, { sections: unknown[] }>;
    };
    expect(theme.source).toBe("installed");
    expect(theme.themeId).toBe("acme.http");
    expect(theme.releaseId).toBe(release.id);
    expect(theme.installationId).toBe(installation.id);
    expect(theme.assetBaseUrl).toBe(
      `/api/storefront/themes/${release.id}/assets`
    );
    expect(theme.templates.index.sections).toHaveLength(2);
  });

  test("publishes settings and templates with camelCase payloads", async () => {
    const { installation } = await uploadInstallAndConsent();
    await request(`/themes/${installation.id}/activate`, {
      method: "POST",
    });

    const settings = await request(
      `/themes/${installation.id}/settings`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: {}, mode: "publish" }),
      }
    );
    expect(settings.status).toBe(200);
    const settingsBody = (await settings.json()) as {
      installation: UploadedInstallation;
    };
    expect(settingsBody.installation.id).toBe(installation.id);

    const templates = await request(
      `/themes/${installation.id}/templates`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          templates: {
            index: {
              key: "index",
              sections: [
                { id: "hero", type: "hero", settings: { heading: "Edited" } },
              ],
            },
          },
        }),
      }
    );
    expect(templates.status).toBe(200);
    const templatesBody = (await templates.json()) as {
      installation: UploadedInstallation;
    };
    expect(templatesBody.installation.id).toBe(installation.id);

    const storefront = await app.request(
      "http://localhost/api/storefront/theme"
    );
    const theme = (await storefront.json()) as {
      templates: Record<string, { sections: { id: string }[] }>;
    };
    expect(theme.templates.index.sections).toHaveLength(1);
    expect(theme.templates.index.sections[0]?.id).toBe("hero");
  });

  test("saves template drafts and discards them", async () => {
    const { installation } = await uploadInstallAndConsent();
    const templates = {
      index: {
        key: "index",
        sections: [{ id: "draft", type: "hero", settings: { heading: "Draft" } }],
      },
    };

    const draft = await request(`/themes/${installation.id}/templates`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ templates, mode: "draft" }),
    });
    expect(draft.status).toBe(200);
    const draftBody = (await draft.json()) as {
      installation: { draftTemplateOverrides: Record<string, unknown> | null };
    };
    expect(draftBody.installation.draftTemplateOverrides?.index).toBeDefined();

    const discarded = await request(`/themes/${installation.id}/draft`, {
      method: "DELETE",
    });
    expect(discarded.status).toBe(200);
    const discardedBody = (await discarded.json()) as {
      installation: { draftTemplateOverrides: Record<string, unknown> | null };
    };
    expect(discardedBody.installation.draftTemplateOverrides).toBeNull();
  });

  test("rejects plugin slots the storefront contract does not expose", async () => {
    const { installation } = await uploadInstallAndConsent();

    const response = await request(
      `/themes/${installation.id}/templates`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          templates: {
            index: {
              key: "index",
              sections: [
                {
                  id: "slot",
                  type: "plugin-slot",
                  settings: { slot: "theme.collection.after" },
                },
              ],
            },
          },
        }),
      }
    );
    expect(response.status).toBe(400);
  });

  test("rejects an invalid zip with a 422 report", async () => {
    const garbage = await upload(encoder.encode("definitely not a zip"));
    expect(garbage.status).toBe(422);
    const garbageBody = (await garbage.json()) as {
      report: { ok: boolean; issues: { code: string }[] };
    };
    expect(garbageBody.report.ok).toBe(false);
    expect(garbageBody.report.issues).toHaveLength(1);
    expect(garbageBody.report.issues[0]?.code).toBe("ZIP_INVALID");

    const unknownSection = await upload(
      themeZip({}, [{ id: "weird", type: "not-a-real-section" }])
    );
    expect(unknownSection.status).toBe(422);
    const unknownBody = (await unknownSection.json()) as {
      report: { ok: boolean; issues: { code: string }[] };
    };
    expect(unknownBody.report.ok).toBe(false);
    expect(
      unknownBody.report.issues.some(
        (issue) => issue.code === "UNKNOWN_SECTION"
      )
    ).toBe(true);
  });

  test("issues a camelCase preview token that resolves the installation", async () => {
    const { release, installation } = await uploadInstallAndConsent();

    const preview = await request(
      `/themes/${installation.id}/preview`,
      { method: "POST" }
    );
    expect(preview.status).toBe(200);
    const previewBody = (await preview.json()) as {
      token: string;
      url: string;
    };
    const claims = await verifyThemePreviewToken(
      themePreviewSecret(env),
      previewBody.token
    );
    const ttl = claims.exp - Date.now();
    expect(ttl).toBeGreaterThan(14 * 60 * 1000);
    expect(ttl).toBeLessThanOrEqual(15 * 60 * 1000);
    expect(previewBody.token.length).toBeGreaterThan(0);
    expect(previewBody.url).toBe(
      `/?themePreview=${encodeURIComponent(previewBody.token)}`
    );
    expect(previewBody.url).not.toContain("theme_preview");

    const storefront = await app.request(
      `http://localhost/api/storefront/theme?themePreview=${encodeURIComponent(previewBody.token)}`
    );
    expect(storefront.status).toBe(200);
    expect(storefront.headers.get("cache-control")).toBe("no-store");
    const theme = (await storefront.json()) as {
      source: string;
      themeId: string;
      releaseId: string;
      installationId: string;
    };
    expect(theme.source).toBe("installed");
    expect(theme.themeId).toBe("acme.http");
    expect(theme.releaseId).toBe(release.id);
    expect(theme.installationId).toBe(installation.id);

    const tampered = await app.request(
      `http://localhost/api/storefront/theme?themePreview=not-a-token`
    );
    expect(tampered.status).toBe(404);
  });

  test("builds an absolute preview URL from the store domain", async () => {
    const { installation } = await uploadInstallAndConsent();
    await testDb()
      .update(store)
      .set({ domain: "preview.example.com" })
      .where(eq(store.id, storeId));

    const preview = await request(
      `/themes/${installation.id}/preview`,
      { method: "POST" }
    );
    expect(preview.status).toBe(200);
    const body = (await preview.json()) as { token: string; url: string };
    expect(body.url).toBe(
      `https://preview.example.com/?themePreview=${encodeURIComponent(
        body.token
      )}`
    );
  });

  test("serves admin previews through an authenticated store-scoped route", async () => {
    const uploaded = await upload(
      themeZip({ preview: "assets/preview.png" }, undefined, {
        "assets/preview.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      })
    );
    expect(uploaded.status).toBe(201);
    const { release } = (await uploaded.json()) as {
      release: UploadedRelease;
    };
    const base = `http://localhost/api/themes/${release.id}/assets/assets/preview.png`;

    const anonymous = await app.request(`${base}?storeId=${storeId}`);
    expect(anonymous.status).toBe(401);

    const missingStore = await app.request(base, { headers: { cookie } });
    expect(missingStore.status).toBe(400);

    const member = await app.request(`${base}?storeId=${storeId}`, {
      headers: { cookie },
    });
    expect(member.status).toBe(200);
    expect(member.headers.get("content-type")).toBe("image/png");
    expect(member.headers.get("cache-control")).toBe("private, max-age=300");

    // A member of another store must not read this store's release assets.
    const foreign = await app.request(`${base}?storeId=str_other`, {
      headers: { cookie },
    });
    expect(foreign.status).toBe(404);
  });

  test("preview with mode=draft carries the draft flag", async () => {
    const { installation } = await uploadInstallAndConsent();
    const response = await request(
      `/themes/${installation.id}/preview?mode=draft`,
      { method: "POST" }
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { token: string };
    const claims = await verifyThemePreviewToken(
      themePreviewSecret(env),
      body.token
    );
    expect(claims.draft).toBe(true);
  });

  test("rejects rollback without a previous release", async () => {
    const { installation } = await uploadInstallAndConsent();
    const rollback = await request(
      `/themes/${installation.id}/rollback`,
      { method: "POST" }
    );
    expect(rollback.status).toBe(409);
    const body = (await rollback.json()) as { type: string; code?: string };
    expect(body.type).toBe("conflict");
    expect(body.code).toBe("theme_not_installed");
  });

  test("rejects installing an older release as a second installation", async () => {
    const { release } = await uploadInstallAndConsent();
    const uploaded = await upload(
      themeZip({ version: "2.0.0" })
    );
    expect(uploaded.status).toBe(201);
    const { release: second } = (await uploaded.json()) as {
      release: UploadedRelease;
    };

    const conflict = await request(`/themes/${second.id}/install`, {
      method: "POST",
    });
    expect(conflict.status).toBe(409);
    const body = (await conflict.json()) as { type: string; code?: string };
    expect(body.type).toBe("conflict");
    expect(body.code).toBe("theme_release_conflict");
    expect(release.id).not.toBe(second.id);
  });

  test("serves assets only for releases referenced by an installation", async () => {
    const uploaded = await upload(themeZip());
    expect(uploaded.status).toBe(201);
    const { release } = (await uploaded.json()) as {
      release: UploadedRelease;
    };
    const assetUrl = `http://localhost/api/storefront/themes/${release.id}/assets/assets/theme.css`;

    const beforeInstall = await app.request(assetUrl);
    expect(beforeInstall.status).toBe(404);

    const installed = await request(`/themes/${release.id}/install`, {
      method: "POST",
    });
    expect(installed.status).toBe(201);

    const afterInstall = await app.request(assetUrl);
    expect(afterInstall.status).toBe(200);
  });

  test("serves preview images for uploaded releases but not styles", async () => {
    const uploaded = await upload(
      themeZip({ preview: "assets/preview.png" }, undefined, {
        "assets/preview.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      })
    );
    expect(uploaded.status).toBe(201);
    const { release } = (await uploaded.json()) as {
      release: UploadedRelease;
    };

    const image = await app.request(
      `http://localhost/api/storefront/themes/${release.id}/assets/assets/preview.png`
    );
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");

    const style = await app.request(
      `http://localhost/api/storefront/themes/${release.id}/assets/assets/theme.css`
    );
    expect(style.status).toBe(404);
  });

  test("serves versioned theme assets with immutable caching", async () => {
    const { release, installation } = await uploadInstallAndConsent();
    await request(`/themes/${installation.id}/activate`, {
      method: "POST",
    });

    const asset = await app.request(
      `http://localhost/api/storefront/themes/${release.id}/assets/assets/theme.css`
    );
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toBe(
      "text/css; charset=utf-8"
    );
    expect(asset.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable"
    );
    expect(asset.headers.get("etag")).toBeTruthy();
    expect(asset.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await asset.text()).toBe("body{color:#111}");

    const missing = await app.request(
      `http://localhost/api/storefront/themes/${release.id}/assets/assets/missing.css`
    );
    expect(missing.status).toBe(404);
  });
});
