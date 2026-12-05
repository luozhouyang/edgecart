import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

import {
  store,
  storeMember,
  themeInstallation,
  themeRelease,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import {
  validateThemePackage,
  type ThemePackageFile,
} from "../../packages/theme-package/src/index.ts";
import {
  acceptThemeConsent,
  activateTheme,
  createThemeRelease,
  createThemePreviewToken,
  installTheme,
  memoryThemeCache,
  publishThemeTemplates,
  updateThemeSettings,
} from "../../packages/theme-runtime/src/index.ts";
import type { ThemeManifest } from "../../packages/theme-sdk/src/index.ts";
import {
  loadStorefrontBootstrap,
  StorefrontNotConfiguredError,
  StorefrontPreviewError,
} from "../../apps/edgecart/src/server/storefront-bootstrap.server.ts";
import { verifyStorefrontReadToken } from "../../apps/edgecart/src/server/storefront-read-token.ts";
import { resetDatabase, seedPricedVariant, testDb } from "./helpers";

const encoder = new TextEncoder();
const SECRET = "bootstrap-preview-secret";
const STORE_ID = "str_test";

async function seedActiveTheme(): Promise<{
  db: CommerceDatabase;
  installationId: string;
  releaseId: string;
}> {
  const db = testDb();
  await db.insert(storeMember).values({
    id: "stmem_bootstrap",
    storeId: STORE_ID,
    userId: "user_owner",
    role: "owner",
  });
  const manifest: ThemeManifest = {
    schemaVersion: 1,
    kind: "theme",
    id: "acme.bootstrap",
    name: "Bootstrap",
    version: "1.0.0",
    engines: { edgecart: "^0.1.0" },
    runtime: "declarative",
    capabilities: [],
    allowedHosts: [],
    settings: [
      { type: "color", name: "brand.color", label: "Brand", default: "#112233" },
    ],
    templates: ["index"],
    slots: [],
    assets: { css: "assets/theme.css", js: null },
  };
  const files: ThemePackageFile[] = [
    { path: "theme.json", bytes: encoder.encode(JSON.stringify(manifest)) },
    {
      path: "templates/index.json",
      bytes: encoder.encode(
        JSON.stringify({ key: "index", sections: [{ id: "hero", type: "hero" }] })
      ),
    },
    { path: "assets/theme.css", bytes: encoder.encode("body{}") },
  ];
  const report = await validateThemePackage(files, { knownSectionTypes: ["hero"] });
  if (!report.ok) throw new Error(JSON.stringify(report.issues));
  const release = await createThemeRelease(
    db,
    (env as unknown as { THEMES: R2Bucket }).THEMES,
    { storeId: STORE_ID, files, bundle: encoder.encode("bootstrap"), report }
  );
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
  return { db, installationId: installation.id, releaseId: release.id };
}

beforeEach(async () => {
  await resetDatabase();
  const seeded = await seedPricedVariant();
  expect(seeded.storeId).toBe(STORE_ID);
});

describe("loadStorefrontBootstrap", () => {
  it("returns the active theme and config", async () => {
    const { db } = await seedActiveTheme();
    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewSecret: SECRET,
      engineEnabled: true,
    });
    expect(result.bootstrap.theme.themeId).toBe("acme.bootstrap");
    expect(result.bootstrap.engineEnabled).toBe(true);
    expect(result.bootstrap.preview).toBeNull();
    expect(result.bootstrap.themeFallback).toBe(false);
    expect(result.previewCookie).toBeNull();
    expect(result.bootstrap.readContext).toEqual(expect.any(String));
    const claims = await verifyStorefrontReadToken(
      SECRET,
      result.bootstrap.readContext!
    );
    expect(claims.storeId).toBe(STORE_ID);
    expect(claims.storeName).toBe("Test store");
  });

  it("selects the storefront store by request host", async () => {
    const { db } = await seedActiveTheme();
    await db
      .update(store)
      .set({ domain: "shop.example.com" })
      .where(eq(store.id, STORE_ID));
    await db.insert(store).values({
      id: "str_second",
      name: "Second store",
      handle: "second-store",
      domain: "other.example.com",
      status: "active",
    });

    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewSecret: SECRET,
      engineEnabled: true,
      host: "other.example.com",
    });
    expect(result.bootstrap.config.store.id).toBe("str_second");
    expect(result.bootstrap.theme.themeId).toBe("edgecart.baseline");
  });

  it("rejects an unknown host when several stores are active", async () => {
    const { db } = await seedActiveTheme();
    await db
      .update(store)
      .set({ domain: "shop.example.com" })
      .where(eq(store.id, STORE_ID));
    await db.insert(store).values({
      id: "str_second",
      name: "Second store",
      handle: "second-store",
      domain: "other.example.com",
      status: "active",
    });

    await expect(
      loadStorefrontBootstrap({
        db,
        cache: memoryThemeCache(),
        previewSecret: SECRET,
        engineEnabled: true,
        host: "unknown.example.net",
      })
    ).rejects.toBeInstanceOf(StorefrontNotConfiguredError);
  });

  it("fills templates the installed theme does not declare from the baseline", async () => {
    const { db } = await seedActiveTheme();
    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewSecret: SECRET,
      engineEnabled: true,
    });
    expect(result.bootstrap.theme.templates.index?.sections[0]?.id).toBe(
      "hero"
    );
    expect(result.bootstrap.theme.templates.product?.sections[0]?.type).toBe(
      "product-detail"
    );
    expect(result.bootstrap.theme.templates.collection?.sections[0]?.type).toBe(
      "collection-products"
    );
  });

  it("ignores a malformed published template override", async () => {
    const { db, installationId } = await seedActiveTheme();
    await db
      .update(themeInstallation)
      .set({
        templateOverrides: {
          index: { key: "index", sections: "not-an-array" },
        },
      })
      .where(eq(themeInstallation.id, installationId));

    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewSecret: SECRET,
      engineEnabled: true,
    });
    expect(result.bootstrap.theme.templates.index?.sections[0]?.id).toBe(
      "hero"
    );
  });

  it("falls back to the baseline for a malformed release template", async () => {
    const { db, releaseId } = await seedActiveTheme();
    await db
      .update(themeRelease)
      .set({
        templates: {
          index: { key: "index", sections: "not-an-array" },
        },
      })
      .where(eq(themeRelease.id, releaseId));

    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewSecret: SECRET,
      engineEnabled: true,
    });
    expect(result.bootstrap.theme.templates.index?.sections[0]?.type).toBe(
      "hero"
    );
  });

  it("reports preview unavailable when preview theme resolution fails", async () => {
    const { db, releaseId, installationId } = await seedActiveTheme();
    await db
      .update(themeRelease)
      .set({ manifest: { invalid: true } })
      .where(eq(themeRelease.id, releaseId));
    const token = await createThemePreviewToken(SECRET, {
      v: 1,
      storeId: STORE_ID,
      installationId,
      releaseId,
      exp: Date.now() + 60_000,
    });

    await expect(
      loadStorefrontBootstrap({
        db,
        cache: memoryThemeCache(),
        previewToken: token,
        previewTokenSource: "url",
        previewSecret: SECRET,
        engineEnabled: true,
      })
    ).rejects.toBeInstanceOf(StorefrontPreviewError);
  });

  it("falls back to the active theme when a cookie preview cannot be resolved", async () => {
    const { db, releaseId, installationId } = await seedActiveTheme();
    await db
      .update(themeRelease)
      .set({ manifest: { invalid: true } })
      .where(eq(themeRelease.id, releaseId));
    const token = await createThemePreviewToken(SECRET, {
      v: 1,
      storeId: STORE_ID,
      installationId,
      releaseId,
      exp: Date.now() + 60_000,
    });

    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewToken: token,
      previewTokenSource: "cookie",
      previewSecret: SECRET,
      engineEnabled: true,
    });
    expect(result.bootstrap.theme.themeId).toBe("edgecart.baseline");
    expect(result.bootstrap.preview).toEqual({ status: "expired" });
    expect(result.previewCookie).toBe("clear");
  });

  it("returns a draft theme and asks the wrapper to set the cookie", async () => {
    const { db, installationId, releaseId } = await seedActiveTheme();
    await updateThemeSettings(db, memoryThemeCache(), {
      storeId: STORE_ID,
      installationId,
      settings: { "brand.color": "#abcdef" },
      mode: "draft",
    });
    const token = await createThemePreviewToken(SECRET, {
      v: 1,
      storeId: STORE_ID,
      installationId,
      releaseId,
      draft: true,
      exp: Date.now() + 60_000,
    });
    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewToken: token,
      previewTokenSource: "url",
      previewSecret: SECRET,
      engineEnabled: true,
    });
    expect(result.bootstrap.preview).toEqual({
      status: "draft",
      installationId,
    });
    expect(result.bootstrap.theme.settings["brand.color"]).toBe("#abcdef");
    expect(result.previewCookie).toBe("set");
  });

  it("clears an expired cookie preview and falls back to the active theme", async () => {
    const { db, installationId, releaseId } = await seedActiveTheme();
    const token = await createThemePreviewToken(SECRET, {
      v: 1,
      storeId: STORE_ID,
      installationId,
      releaseId,
      exp: Date.now() - 1_000,
    });
    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewToken: token,
      previewTokenSource: "cookie",
      previewSecret: SECRET,
      engineEnabled: true,
    });
    expect(result.bootstrap.preview).toEqual({ status: "expired" });
    expect(result.bootstrap.theme.themeId).toBe("acme.bootstrap");
    expect(result.previewCookie).toBe("clear");
  });

  it("rejects an invalid URL preview token", async () => {
    const { db } = await seedActiveTheme();
    await expect(
      loadStorefrontBootstrap({
        db,
        cache: memoryThemeCache(),
        previewToken: "not-a-token",
        previewTokenSource: "url",
        previewSecret: SECRET,
        engineEnabled: true,
      })
    ).rejects.toBeInstanceOf(StorefrontPreviewError);
  });

  it("rejects an invalid URL preview token when the engine is off", async () => {
    const { db } = await seedActiveTheme();
    await expect(
      loadStorefrontBootstrap({
        db,
        cache: memoryThemeCache(),
        previewToken: "not-a-token",
        previewTokenSource: "url",
        previewSecret: SECRET,
        engineEnabled: false,
      })
    ).rejects.toBeInstanceOf(StorefrontPreviewError);
  });

  it("keeps a valid URL preview token but reports preview unavailable when the engine is off", async () => {
    const { db, installationId, releaseId } = await seedActiveTheme();
    const token = await createThemePreviewToken(SECRET, {
      v: 1,
      storeId: STORE_ID,
      installationId,
      releaseId,
      exp: Date.now() + 60_000,
    });
    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewToken: token,
      previewTokenSource: "url",
      previewSecret: SECRET,
      engineEnabled: false,
    });

    expect(result.bootstrap.theme.source).toBe("builtin");
    expect(result.bootstrap.theme.themeId).toBe("edgecart.baseline");
    expect(result.bootstrap.preview).toEqual({ status: "unavailable" });
    expect(result.previewCookie).toBe("set");
  });

  it("clears an expired cookie preview token when the engine is off", async () => {
    const { db, installationId, releaseId } = await seedActiveTheme();
    const token = await createThemePreviewToken(SECRET, {
      v: 1,
      storeId: STORE_ID,
      installationId,
      releaseId,
      exp: Date.now() - 1_000,
    });
    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewToken: token,
      previewTokenSource: "cookie",
      previewSecret: SECRET,
      engineEnabled: false,
    });

    expect(result.bootstrap.theme.themeId).toBe("edgecart.baseline");
    expect(result.bootstrap.preview).toEqual({ status: "expired" });
    expect(result.previewCookie).toBe("clear");
  });

  it("rejects a valid URL preview token for a missing installation when the engine is off", async () => {
    const { db, releaseId } = await seedActiveTheme();
    const token = await createThemePreviewToken(SECRET, {
      v: 1,
      storeId: STORE_ID,
      installationId: "inst_missing",
      releaseId,
      exp: Date.now() + 60_000,
    });

    await expect(
      loadStorefrontBootstrap({
        db,
        cache: memoryThemeCache(),
        previewToken: token,
        previewTokenSource: "url",
        previewSecret: SECRET,
        engineEnabled: false,
      })
    ).rejects.toBeInstanceOf(StorefrontPreviewError);
  });

  it("returns the baseline theme when no theme is active", async () => {
    const result = await loadStorefrontBootstrap({
      db: testDb(),
      cache: memoryThemeCache(),
      previewSecret: SECRET,
      engineEnabled: true,
    });
    expect(result.bootstrap.theme.source).toBe("builtin");
    expect(result.bootstrap.theme.themeId).toBe("edgecart.baseline");
    expect(result.bootstrap.themeFallback).toBe(false);
    expect(result.bootstrap.preview).toBeNull();
  });

  it("returns published settings and templates for a published preview token", async () => {
    const { db, installationId, releaseId } = await seedActiveTheme();
    await updateThemeSettings(db, memoryThemeCache(), {
      storeId: STORE_ID,
      installationId,
      settings: { "brand.color": "#abcdef" },
      mode: "draft",
    });
    await publishThemeTemplates(db, memoryThemeCache(), {
      storeId: STORE_ID,
      installationId,
      templates: {
        index: {
          key: "index",
          sections: [{ id: "draft-hero", type: "hero" }],
        },
      },
      mode: "draft",
      knownSectionTypes: ["hero"],
    });
    const token = await createThemePreviewToken(SECRET, {
      v: 1,
      storeId: STORE_ID,
      installationId,
      releaseId,
      exp: Date.now() + 60_000,
    });
    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewToken: token,
      previewTokenSource: "url",
      previewSecret: SECRET,
      engineEnabled: true,
    });
    expect(result.bootstrap.preview).toEqual({
      status: "published",
      installationId,
    });
    expect(result.bootstrap.theme.settings["brand.color"]).toBe("#112233");
    expect(result.bootstrap.theme.templates.index?.sections[0]?.id).toBe(
      "hero"
    );
    expect(result.previewCookie).toBe("set");
  });

  it("returns the baseline theme when the engine is off", async () => {
    const { db } = await seedActiveTheme();
    const result = await loadStorefrontBootstrap({
      db,
      cache: memoryThemeCache(),
      previewSecret: SECRET,
      engineEnabled: false,
    });
    expect(result.bootstrap.theme.source).toBe("builtin");
    expect(result.bootstrap.theme.themeId).toBe("edgecart.baseline");
    expect(result.bootstrap.engineEnabled).toBe(false);
    expect(result.bootstrap.readContext).toBeNull();
  });
});
