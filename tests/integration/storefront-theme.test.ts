import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";

import app from "../../apps/edgecart/src/server/app.ts";
import { themePreviewSecret } from "../../apps/edgecart/src/server/bindings.ts";
import { THEME_PREVIEW_COOKIE } from "../../apps/edgecart/src/lib/theme/preview-cookie.ts";
import {
  themeInstallation,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import {
  validateThemePackage,
  type ThemePackageFile,
} from "../../packages/theme-package/src/index.ts";
import {
  acceptThemeConsent,
  activateTheme,
  createThemePreviewToken,
  createThemeRelease,
  installTheme,
  memoryThemeCache,
} from "../../packages/theme-runtime/src/index.ts";
import type {
  ThemeManifest,
  ThemeSectionInstance,
} from "../../packages/theme-sdk/src/index.ts";
import { resetDatabase, seedPaymentCollection, testDb } from "./helpers";

const encoder = new TextEncoder();
const CSS = "body{color:#224466;font-family:sans-serif}";

let storeId = "";

function themeBucket(): R2Bucket {
  return (env as unknown as { THEMES: R2Bucket }).THEMES;
}

interface ThemeResponse {
  source: string;
  installationId: string | null;
  releaseId: string | null;
  themeId: string;
  version: string;
  manifest: { id: string; version: string };
  settings: Record<string, unknown>;
  templates: Record<
    string,
    { sections: Array<{ id: string; [key: string]: unknown }> }
  >;
  assetBaseUrl: string;
}

interface SeededTheme {
  db: CommerceDatabase;
  releaseId: string;
  installationId: string;
}

async function seedActiveTheme(): Promise<SeededTheme> {
  const db = testDb();
  const manifest: ThemeManifest = {
    schemaVersion: 1,
    kind: "theme",
    id: "acme.storefront",
    name: "Acme Storefront",
    version: "1.0.0",
    engines: { edgecart: "^0.1.0" },
    runtime: "declarative",
    capabilities: [],
    allowedHosts: [],
    settings: [],
    templates: ["index"],
    slots: [],
    assets: { css: "assets/theme.css", js: null },
  };
  const sections: ThemeSectionInstance[] = [
    { id: "hero-main", type: "hero", settings: { heading: "Storefront" } },
    {
      id: "slot",
      type: "plugin-slot",
      settings: { slot: "theme.home.after" },
    },
  ];
  const files: ThemePackageFile[] = [
    {
      path: "theme.json",
      bytes: encoder.encode(JSON.stringify(manifest)),
    },
    {
      path: "templates/index.json",
      bytes: encoder.encode(JSON.stringify({ key: "index", sections })),
    },
    { path: "assets/theme.css", bytes: encoder.encode(CSS) },
  ];
  const report = await validateThemePackage(files, {
    knownSectionTypes: ["hero", "plugin-slot"],
    knownSlots: ["theme.home.after"],
  });
  if (!report.ok) {
    throw new Error(JSON.stringify(report.issues));
  }

  const release = await createThemeRelease(db, themeBucket(), {
    storeId,
    files,
    bundle: encoder.encode("storefront-bundle"),
    report,
  });
  const installation = await installTheme(db, {
    storeId,
    releaseId: release.id,
    actorId: "user_1",
  });
  await acceptThemeConsent(db, {
    storeId,
    installationId: installation.id,
    actorId: "user_1",
  });
  await activateTheme(db, memoryThemeCache(), {
    storeId,
    installationId: installation.id,
    actorId: "user_1",
  });

  return { db, releaseId: release.id, installationId: installation.id };
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPaymentCollection();
  storeId = seeded.storeId;
});

describe("GET /api/storefront/theme", () => {
  test("serves the built-in baseline theme when none is active", async () => {
    const response = await app.request(
      "http://localhost/api/storefront/theme"
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = (await response.json()) as ThemeResponse;
    expect(body.themeId).toBe("edgecart.baseline");
    expect(body.source).toBe("builtin");
    expect(body.installationId).toBeNull();
    expect(body.releaseId).toBeNull();
    expect(body.assetBaseUrl).toBe("");
    expect(body.templates.index.sections.length).toBeGreaterThan(0);
  });

  test("uses camelCase fields and hides snake_case aliases", async () => {
    const response = await app.request(
      "http://localhost/api/storefront/theme"
    );
    const body = (await response.json()) as Record<string, unknown>;

    expect(body.themeId).toBeDefined();
    expect(body.assetBaseUrl).toBeDefined();
    expect(body.installationId).toBeDefined();
    expect(body.releaseId).toBeDefined();
    expect(body.theme_id).toBeUndefined();
    expect(body.asset_base_url).toBeUndefined();
  });

  test("reflects the active installed theme", async () => {
    const seeded = await seedActiveTheme();

    const response = await app.request(
      "http://localhost/api/storefront/theme"
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = (await response.json()) as ThemeResponse;
    expect(body.source).toBe("installed");
    expect(body.themeId).toBe("acme.storefront");
    expect(body.releaseId).toBe(seeded.releaseId);
    expect(body.installationId).toBe(seeded.installationId);
    expect(body.assetBaseUrl).toBe(
      `/api/storefront/themes/${seeded.releaseId}/assets`
    );
    expect(body.templates.index.sections).toHaveLength(2);
  });
});

describe("GET /api/storefront/theme preview", () => {
  test("resolves a signed preview token for the deployment store", async () => {
    const seeded = await seedActiveTheme();
    const token = await createThemePreviewToken(themePreviewSecret(undefined), {
      v: 1,
      storeId,
      installationId: seeded.installationId,
      releaseId: seeded.releaseId,
      exp: Date.now() + 60_000,
    });

    const response = await app.request(
      `http://localhost/api/storefront/theme?themePreview=${encodeURIComponent(token)}`
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = (await response.json()) as ThemeResponse;
    expect(body.source).toBe("installed");
    expect(body.themeId).toBe("acme.storefront");
    expect(body.installationId).toBe(seeded.installationId);

    const rejected = await app.request(
      "http://localhost/api/storefront/theme?themePreview=not-a-token"
    );
    expect(rejected.status).toBe(404);
  });

  test("serves the draft theme for a draft preview token", async () => {
    const seeded = await seedActiveTheme();
    await testDb()
      .update(themeInstallation)
      .set({
        draftSettings: {},
        draftTemplateOverrides: {
          index: {
            key: "index",
            sections: [{ id: "draft", type: "hero", settings: { heading: "Draft" } }],
          },
        },
      })
      .where(eq(themeInstallation.id, seeded.installationId));
    const token = await createThemePreviewToken(
      themePreviewSecret(env),
      {
        v: 1,
        storeId,
        installationId: seeded.installationId,
        releaseId: seeded.releaseId,
        draft: true,
        exp: Date.now() + 60_000,
      }
    );
    const response = await app.request(
      `http://localhost/api/storefront/theme?themePreview=${encodeURIComponent(token)}`
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as ThemeResponse;
    expect(body.templates.index.sections[0]?.id).toBe("draft");
  });

  test("clears an expired preview cookie and serves the active theme", async () => {
    const seeded = await seedActiveTheme();
    const token = await createThemePreviewToken(themePreviewSecret(env), {
      v: 1,
      storeId,
      installationId: seeded.installationId,
      releaseId: seeded.releaseId,
      exp: Date.now() - 1_000,
    });

    const response = await app.request(
      "http://localhost/api/storefront/theme",
      {
        headers: {
          cookie: THEME_PREVIEW_COOKIE + "=" + token,
        },
      }
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("set-cookie")).toContain(
      `${THEME_PREVIEW_COOKIE}=`
    );
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");

    const body = (await response.json()) as ThemeResponse;
    expect(body.source).toBe("installed");
    expect(body.installationId).toBe(seeded.installationId);
  });
});

describe("GET /api/storefront/theme-preview/exit", () => {
  test("exit clears the preview cookie and redirects home", async () => {
    const response = await app.request(
      "http://localhost/api/storefront/theme-preview/exit",
      {
        headers: {
          cookie: ["edgecart_theme_preview", "placeholder-token"].join("="),
        },
      }
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/");
    expect(response.headers.get("set-cookie")).toContain(
      "edgecart_theme_preview="
    );
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});

describe("GET /api/storefront/themes/:releaseId/assets/*", () => {
  test("serves versioned assets with immutable caching", async () => {
    const seeded = await seedActiveTheme();

    const response = await app.request(
      `http://localhost/api/storefront/themes/${seeded.releaseId}/assets/assets/theme.css`
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/css; charset=utf-8"
    );
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable"
    );
    expect(response.headers.get("etag")).toBeTruthy();
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).toBe(CSS);

    const missing = await app.request(
      `http://localhost/api/storefront/themes/${seeded.releaseId}/assets/assets/missing.css`
    );
    expect(missing.status).toBe(404);
  });
});
