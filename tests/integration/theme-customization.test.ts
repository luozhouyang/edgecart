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
  publishThemeTemplates,
  rollbackThemeCustomization,
  updateThemeSettings,
} from "../../packages/theme-runtime/src/index.ts";
import type {
  ThemeManifest,
  ThemeSectionInstance,
  ThemeSettingField,
} from "../../packages/theme-sdk/src/index.ts";
import { resetDatabase, testDb } from "./helpers";

const encoder = new TextEncoder();
const STORE_ID = "str_theme";

const SETTINGS: ThemeSettingField[] = [
  {
    type: "color",
    name: "brand.color",
    label: "Brand color",
    default: "#112233",
  },
  {
    type: "select",
    name: "layout.style",
    label: "Layout",
    options: [
      { label: "Grid", value: "grid" },
      { label: "List", value: "list" },
    ],
    default: "grid",
  },
];

function themeBucket(): R2Bucket {
  return (env as unknown as { THEMES: R2Bucket }).THEMES;
}

async function seedRelease(db: CommerceDatabase, r2: R2Bucket) {
  const manifest: ThemeManifest = {
    schemaVersion: 1,
    kind: "theme",
    id: "acme.custom",
    name: "Acme Custom",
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
  const sections: ThemeSectionInstance[] = [
    { id: "hero-main", type: "hero", settings: { title: "Base" } },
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
      bytes: encoder.encode("body{color:#111}"),
    },
  ];
  const report = await validateThemePackage(files, {
    knownSectionTypes: ["hero", "plugin-slot"],
    knownSlots: ["product.reviews"],
  });
  if (!report.ok) {
    throw new Error(JSON.stringify(report.issues));
  }
  return await createThemeRelease(db, r2, {
    storeId: STORE_ID,
    files,
    bundle: encoder.encode("custom-bundle"),
    report,
  });
}

async function installed(database: CommerceDatabase, r2: R2Bucket) {
  const release = await seedRelease(database, r2);
  const installation = await installTheme(database, {
    storeId: STORE_ID,
    releaseId: release.id,
    actorId: "user_1",
  });
  await acceptThemeConsent(database, {
    storeId: STORE_ID,
    installationId: installation.id,
    actorId: "user_1",
  });
  return installation;
}

beforeEach(async () => {
  await resetDatabase();
  await testDb().insert(store).values({
    id: STORE_ID,
    name: "Theme store",
    handle: "theme-store",
  });
});

describe("theme customization", () => {
  it("validates and publishes settings while keeping drafts separate", async () => {
    const db = testDb();
    const installation = await installed(db, themeBucket());
    const cache = memoryThemeCache();

    await expect(
      updateThemeSettings(db, cache, {
        storeId: STORE_ID,
        installationId: installation.id,
        settings: { "brand.color": "not-a-color" },
        mode: "publish",
        actorId: "user_1",
      })
    ).rejects.toThrow(/hex color/);

    await updateThemeSettings(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      settings: {
        "brand.color": "#00ff00",
        "layout.style": "list",
      },
      mode: "draft",
      actorId: "user_1",
    });
    const [draft] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, installation.id));
    expect(draft?.settings).toEqual({});
    expect(draft?.draftSettings).toEqual({
      "brand.color": "#00ff00",
      "layout.style": "list",
    });

    await updateThemeSettings(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      settings: {
        "brand.color": "#00ff00",
        "layout.style": "list",
      },
      mode: "publish",
      actorId: "user_1",
    });
    const [published] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, installation.id));
    expect(published?.settings).toEqual({
      "brand.color": "#00ff00",
      "layout.style": "list",
    });
    expect(published?.draftSettings).toBeNull();
  });

  it("publishes validated template overrides", async () => {
    const db = testDb();
    const installation = await installed(db, themeBucket());
    const cache = memoryThemeCache();

    await publishThemeTemplates(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      templates: {
        index: {
          key: "index",
          sections: [
            {
              id: "hero-override",
              type: "hero",
              settings: { title: "Override" },
            },
            {
              id: "slot-reviews",
              type: "plugin-slot",
              settings: { slot: "product.reviews" },
            },
          ],
        },
      },
      knownSectionTypes: ["hero", "plugin-slot"],
      knownSlots: ["product.reviews"],
      actorId: "user_1",
    });

    const [row] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, installation.id));
    const overrides = row?.templateOverrides as {
      index?: { sections: Array<{ id: string; type: string }> };
    };
    expect(overrides.index?.sections.map((section) => section.id)).toEqual([
      "hero-override",
      "slot-reviews",
    ]);
    expect(row?.draftTemplateOverrides).toBeNull();

    await expect(
      publishThemeTemplates(db, cache, {
        storeId: STORE_ID,
        installationId: installation.id,
        templates: {
          index: {
            key: "index",
            sections: [
              { id: "mystery", type: "mystery-section" },
            ],
          },
        },
        knownSectionTypes: ["hero", "plugin-slot"],
        knownSlots: ["product.reviews"],
      })
    ).rejects.toThrow(/unknown section/);

    await expect(
      publishThemeTemplates(db, cache, {
        storeId: STORE_ID,
        installationId: installation.id,
        templates: {
          index: {
            key: "index",
            sections: [
              {
                id: "bad-slot",
                type: "plugin-slot",
                settings: { slot: "not.known" },
              },
            ],
          },
        },
        knownSectionTypes: ["hero", "plugin-slot"],
        knownSlots: ["product.reviews"],
      })
    ).rejects.toThrow(/Unknown plugin slot/);
  });

  it("merges new template overrides instead of replacing the map", async () => {
    const db = testDb();
    const installation = await installed(db, themeBucket());
    const cache = memoryThemeCache();

    await publishThemeTemplates(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      templates: {
        index: {
          key: "index",
          sections: [{ id: "index-hero", type: "hero" }],
        },
      },
      knownSectionTypes: ["hero", "plugin-slot"],
      knownSlots: ["product.reviews"],
    });
    await publishThemeTemplates(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      templates: {
        product: {
          key: "product",
          sections: [{ id: "product-hero", type: "hero" }],
        },
      },
      knownSectionTypes: ["hero", "plugin-slot"],
      knownSlots: ["product.reviews"],
    });

    const [row] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, installation.id));
    const overrides = row?.templateOverrides as Record<
      string,
      { sections: Array<{ id: string }> }
    >;
    expect(overrides.index?.sections.map((section) => section.id)).toEqual([
      "index-hero",
    ]);
    expect(overrides.product?.sections.map((section) => section.id)).toEqual([
      "product-hero",
    ]);
  });

  it("rolls customization back to release defaults", async () => {
    const db = testDb();
    const installation = await installed(db, themeBucket());
    const cache = memoryThemeCache();

    await updateThemeSettings(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      settings: { "brand.color": "#abcdef" },
      mode: "publish",
    });
    await publishThemeTemplates(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      templates: {
        index: {
          key: "index",
          sections: [{ id: "hero-only", type: "hero" }],
        },
      },
      knownSectionTypes: ["hero", "plugin-slot"],
      knownSlots: ["product.reviews"],
    });

    const rolledBack = await rollbackThemeCustomization(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      actorId: "user_1",
    });
    expect(rolledBack.settings).toEqual({});
    expect(rolledBack.templateOverrides).toBeNull();
    expect(rolledBack.draftSettings).toBeNull();
  });
});
