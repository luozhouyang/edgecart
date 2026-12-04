import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";

import { store, type CommerceDatabase } from "../../packages/commerce/src/index.ts";
import {
  validateThemePackage,
  type ThemePackageFile,
} from "../../packages/theme-package/src/index.ts";
import {
  acceptThemeConsent,
  activateTheme,
  createThemeRelease,
  deactivateTheme,
  installTheme,
  memoryThemeCache,
  resolveActiveTheme,
  resolveThemeInstallation,
  serveThemeAsset,
} from "../../packages/theme-runtime/src/index.ts";
import type {
  ThemeManifest,
  ThemeSectionInstance,
} from "../../packages/theme-sdk/src/index.ts";
import { resetDatabase, testDb } from "./helpers";

const encoder = new TextEncoder();
const STORE_ID = "str_theme";
const CSS = "body{color:#224466;font-family:sans-serif}";

function themeBucket(): R2Bucket {
  return (env as unknown as { THEMES: R2Bucket }).THEMES;
}

interface Seeded {
  releaseId: string;
  installationId: string;
  files: ThemePackageFile[];
}

async function seedAndActivate(
  db: CommerceDatabase,
  r2: R2Bucket
): Promise<Seeded> {
  const manifest: ThemeManifest = {
    schemaVersion: 1,
    kind: "theme",
    id: "acme.resolve",
    name: "Acme Resolve",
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
    { id: "hero-main", type: "hero", settings: { title: "Resolved" } },
  ];
  const files: ThemePackageFile[] = [
    {
      path: "theme.json",
      bytes: encoder.encode(JSON.stringify(manifest)),
    },
    {
      path: "templates/index.json",
      bytes: encoder.encode(
        JSON.stringify({ key: "index", sections })
      ),
    },
    {
      path: "assets/theme.css",
      bytes: encoder.encode(CSS),
    },
  ];
  const report = await validateThemePackage(files, {
    knownSectionTypes: ["hero", "plugin-slot"],
    knownSlots: ["product.reviews"],
  });
  if (!report.ok) {
    throw new Error(JSON.stringify(report.issues));
  }
  const release = await createThemeRelease(db, r2, {
    storeId: STORE_ID,
    files,
    bundle: encoder.encode("resolve-bundle"),
    report,
  });
  const installation = await installTheme(db, {
    storeId: STORE_ID,
    releaseId: release.id,
    actorId: "user_1",
  });
  await acceptThemeConsent(db, {
    storeId: STORE_ID,
    installationId: installation.id,
    actorId: "user_1",
  });
  await activateTheme(db, memoryThemeCache(), {
    storeId: STORE_ID,
    installationId: installation.id,
    actorId: "user_1",
  });
  return {
    releaseId: release.id,
    installationId: installation.id,
    files,
  };
}

beforeEach(async () => {
  await resetDatabase();
  await testDb().insert(store).values({
    id: STORE_ID,
    name: "Theme store",
    handle: "theme-store",
  });
});

describe("theme resolution", () => {
  it("resolves the active theme with settings and templates", async () => {
    const db = testDb();
    const seeded = await seedAndActivate(db, themeBucket());
    const theme = await resolveActiveTheme(db, memoryThemeCache(), {
      storeId: STORE_ID,
    });

    expect(theme).not.toBeNull();
    expect(theme?.source).toBe("installed");
    expect(theme?.themeId).toBe("acme.resolve");
    expect(theme?.installationId).toBe(seeded.installationId);
    expect(theme?.releaseId).toBe(seeded.releaseId);
    expect(theme?.templates.index?.sections.length).toBeGreaterThan(0);
    expect(theme?.templates.index?.sections[0]?.id).toBe("hero-main");
    expect(theme?.assetBaseUrl).toBe(
      `/api/storefront/themes/${seeded.releaseId}/assets`
    );
  });

  it("returns null when no theme is active and after deactivation", async () => {
    const db = testDb();
    const cache = memoryThemeCache();

    expect(
      await resolveActiveTheme(db, cache, { storeId: "str_empty" })
    ).toBeNull();

    const seeded = await seedAndActivate(db, themeBucket());
    expect(
      await resolveActiveTheme(db, cache, { storeId: STORE_ID })
    ).not.toBeNull();

    await deactivateTheme(db, cache, {
      storeId: STORE_ID,
      installationId: seeded.installationId,
      actorId: "user_1",
    });
    expect(
      await resolveActiveTheme(db, cache, { storeId: STORE_ID })
    ).toBeNull();
  });

  it("resolves a specific installation for preview", async () => {
    const db = testDb();
    const seeded = await seedAndActivate(db, themeBucket());
    await deactivateTheme(db, memoryThemeCache(), {
      storeId: STORE_ID,
      installationId: seeded.installationId,
      actorId: "user_1",
    });

    const theme = await resolveThemeInstallation(db, {
      storeId: STORE_ID,
      installationId: seeded.installationId,
    });
    expect(theme?.installationId).toBe(seeded.installationId);
    expect(theme?.releaseId).toBe(seeded.releaseId);

    expect(
      await resolveThemeInstallation(db, {
        storeId: "str_other",
        installationId: seeded.installationId,
      })
    ).toBeNull();
  });

  it("serves release assets scoped to the store", async () => {
    const db = testDb();
    const r2 = themeBucket();
    const seeded = await seedAndActivate(db, r2);

    const asset = await serveThemeAsset(db, r2, {
      storeId: STORE_ID,
      releaseId: seeded.releaseId,
      path: "assets/theme.css",
    });
    expect(asset).not.toBeNull();
    expect(asset?.contentType).toBe("text/css; charset=utf-8");
    expect(new TextDecoder().decode(asset?.bytes)).toBe(CSS);
    expect(asset?.etag.length).toBeGreaterThan(0);

    expect(
      await serveThemeAsset(db, r2, {
        storeId: STORE_ID,
        releaseId: seeded.releaseId,
        path: "assets/missing.css",
      })
    ).toBeNull();

    await db.insert(store).values({
      id: "str_other",
      name: "Other store",
      handle: "other-store",
    });
    expect(
      await serveThemeAsset(db, r2, {
        storeId: "str_other",
        releaseId: seeded.releaseId,
        path: "assets/theme.css",
      })
    ).toBeNull();
  });
});
