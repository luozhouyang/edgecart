import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

import {
  store,
  themeInstallation,
  type CommerceDatabase,
} from "../../packages/commerce/src/index.ts";
import {
  validateThemePackage,
  type ThemePackageFile,
} from "../../packages/theme-package/src/index.ts";
import {
  acceptThemeConsent,
  createThemeRelease,
  installTheme,
  memoryThemeCache,
  resolveThemeInstallation,
  updateThemeSettings,
} from "../../packages/theme-runtime/src/index.ts";
import type {
  ThemeManifest,
  ThemeSettingField,
} from "../../packages/theme-sdk/src/index.ts";
import { resetDatabase, testDb } from "./helpers";

const encoder = new TextEncoder();
const STORE_ID = "str_draft";

const SETTINGS: ThemeSettingField[] = [
  {
    type: "color",
    name: "brand.color",
    label: "Brand",
    default: "#112233",
  },
];

async function seed(): Promise<{
  db: CommerceDatabase;
  installationId: string;
}> {
  const db = testDb();
  const manifest: ThemeManifest = {
    schemaVersion: 1,
    kind: "theme",
    id: "acme.draft",
    name: "Draft",
    version: "1.0.0",
    engines: { edgecart: "^0.1.0" },
    runtime: "declarative",
    capabilities: [],
    allowedHosts: [],
    settings: SETTINGS,
    templates: ["index"],
    slots: [],
    assets: { css: "assets/theme.css", js: null },
  };
  const files: ThemePackageFile[] = [
    {
      path: "theme.json",
      bytes: encoder.encode(JSON.stringify(manifest)),
    },
    {
      path: "templates/index.json",
      bytes: encoder.encode(
        JSON.stringify({
          key: "index",
          sections: [{ id: "hero", type: "hero", settings: { title: "Base" } }],
        })
      ),
    },
    { path: "assets/theme.css", bytes: encoder.encode("body{}") },
  ];
  const report = await validateThemePackage(files, {
    knownSectionTypes: ["hero"],
  });
  if (!report.ok) throw new Error(JSON.stringify(report.issues));
  const release = await createThemeRelease(db, (env as unknown as { THEMES: R2Bucket }).THEMES, {
    storeId: STORE_ID,
    files,
    bundle: encoder.encode("draft-bundle"),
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
  return { db, installationId: installation.id };
}

beforeEach(async () => {
  await resetDatabase();
  await testDb().insert(store).values({
    id: STORE_ID,
    name: "Draft store",
    handle: "draft-store",
  });
});

describe("draft-aware theme resolution", () => {
  it("uses draft settings and templates only when requested", async () => {
    const { db, installationId } = await seed();
    const cache = memoryThemeCache();
    await updateThemeSettings(db, cache, {
      storeId: STORE_ID,
      installationId,
      settings: { "brand.color": "#abcdef" },
      mode: "draft",
    });
    await db
      .update(themeInstallation)
      .set({
        draftTemplateOverrides: {
          index: {
            key: "index",
            sections: [
              { id: "draft", type: "hero", settings: { title: "Draft" } },
            ],
          },
        },
      })
      .where(eq(themeInstallation.id, installationId));

    const published = await resolveThemeInstallation(db, {
      storeId: STORE_ID,
      installationId,
    });
    expect(published?.settings["brand.color"]).toBe("#112233");
    expect(published?.templates.index?.sections[0]?.id).toBe("hero");

    const draft = await resolveThemeInstallation(db, {
      storeId: STORE_ID,
      installationId,
      useDraft: true,
    });
    expect(draft?.settings["brand.color"]).toBe("#abcdef");
    expect(draft?.templates.index?.sections[0]?.id).toBe("draft");
  });

  it("ignores malformed draft templates and keeps valid drafts", async () => {
    const { db, installationId } = await seed();
    await db
      .update(themeInstallation)
      .set({
        draftTemplateOverrides: {
          index: { key: "index", sections: "not-an-array" },
          product: {
            key: "product",
            sections: [{ id: "draft-product", type: "hero" }],
          },
          not_a_template: { sections: [] },
        },
      })
      .where(eq(themeInstallation.id, installationId));

    const draft = await resolveThemeInstallation(db, {
      storeId: STORE_ID,
      installationId,
      useDraft: true,
    });

    expect(draft?.templates.index?.sections[0]?.id).toBe("hero");
    expect(draft?.templates.product?.sections[0]?.id).toBe("draft-product");
    expect(draft?.templates).not.toHaveProperty("not_a_template");
  });

  it("falls back to published settings when draft settings are invalid", async () => {
    const { db, installationId } = await seed();
    await db
      .update(themeInstallation)
      .set({ draftSettings: { "brand.color": "not-a-color" } })
      .where(eq(themeInstallation.id, installationId));

    const draft = await resolveThemeInstallation(db, {
      storeId: STORE_ID,
      installationId,
      useDraft: true,
    });
    expect(draft?.settings["brand.color"]).toBe("#112233");
  });
});
