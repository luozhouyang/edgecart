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
  discardThemeDraft,
  installTheme,
  memoryThemeCache,
  publishThemeTemplates,
  resolveThemeInstallation,
  rollbackTheme,
  rollbackThemeCustomization,
  updateThemeSettings,
  upgradeTheme,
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

async function seedRelease(
  db: CommerceDatabase,
  r2: R2Bucket,
  version = "1.0.0"
) {
  const manifest: ThemeManifest = {
    schemaVersion: 1,
    kind: "theme",
    id: "acme.custom",
    name: "Acme Custom",
    version,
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
    bundle: encoder.encode(`custom-bundle:${version}`),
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

  it("saves template drafts without changing the published theme", async () => {
    const db = testDb();
    const installation = await installed(db, themeBucket());
    const installationId = installation.id;
    const cache = memoryThemeCache();

    const draftRow = await publishThemeTemplates(db, cache, {
      storeId: STORE_ID,
      installationId,
      templates: {
        index: {
          key: "index",
          sections: [{ id: "draft", type: "hero", settings: { title: "Draft" } }],
        },
      },
      mode: "draft",
      knownSectionTypes: ["hero"],
    });
    expect(draftRow.draftTemplateOverrides?.index).toBeDefined();

    const published = await resolveThemeInstallation(db, {
      storeId: STORE_ID,
      installationId,
    });
    expect(published?.templates.index?.sections[0]?.id).toBe("hero-main");

    const draft = await resolveThemeInstallation(db, {
      storeId: STORE_ID,
      installationId,
      useDraft: true,
    });
    expect(draft?.templates.index?.sections[0]?.id).toBe("draft");
  });

  it("publishes template drafts and clears only the published keys", async () => {
    const db = testDb();
    const installation = await installed(db, themeBucket());
    const installationId = installation.id;
    const cache = memoryThemeCache();

    await publishThemeTemplates(db, cache, {
      storeId: STORE_ID,
      installationId,
      templates: {
        index: {
          key: "index",
          sections: [{ id: "draft-index", type: "hero" }],
        },
        product: {
          key: "product",
          sections: [{ id: "draft-product", type: "hero" }],
        },
      },
      mode: "draft",
      knownSectionTypes: ["hero"],
    });

    const publishedRow = await publishThemeTemplates(db, cache, {
      storeId: STORE_ID,
      installationId,
      templates: {
        index: {
          key: "index",
          sections: [{ id: "published-index", type: "hero" }],
        },
      },
      mode: "publish",
      knownSectionTypes: ["hero"],
    });

    expect(publishedRow.templateOverrides?.index).toBeDefined();
    expect(publishedRow.draftTemplateOverrides?.index).toBeUndefined();
    expect(publishedRow.draftTemplateOverrides?.product).toBeDefined();

    const resolved = await resolveThemeInstallation(db, {
      storeId: STORE_ID,
      installationId,
    });
    expect(resolved?.templates.index?.sections[0]?.id).toBe("published-index");
    expect(resolved?.templates.product).toBeUndefined();

    const resolvedDraft = await resolveThemeInstallation(db, {
      storeId: STORE_ID,
      installationId,
      useDraft: true,
    });
    expect(resolvedDraft?.templates.index?.sections[0]?.id).toBe(
      "published-index"
    );
    expect(resolvedDraft?.templates.product?.sections[0]?.id).toBe(
      "draft-product"
    );
  });

  it("keeps concurrent draft saves for different template keys", async () => {
    const db = testDb();
    const installation = await installed(db, themeBucket());
    const cache = memoryThemeCache();
    const common = {
      storeId: STORE_ID,
      installationId: installation.id,
      mode: "draft" as const,
      knownSectionTypes: ["hero"],
    };

    await Promise.all([
      publishThemeTemplates(db, cache, {
        ...common,
        templates: {
          index: {
            key: "index",
            sections: [{ id: "concurrent-index", type: "hero" }],
          },
        },
      }),
      publishThemeTemplates(db, cache, {
        ...common,
        templates: {
          product: {
            key: "product",
            sections: [{ id: "concurrent-product", type: "hero" }],
          },
        },
      }),
    ]);

    const [row] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, installation.id));
    const drafts = row?.draftTemplateOverrides as Record<
      string,
      { sections: Array<{ id: string }> }
    >;
    expect(drafts.index?.sections.map((section) => section.id)).toEqual([
      "concurrent-index",
    ]);
    expect(drafts.product?.sections.map((section) => section.id)).toEqual([
      "concurrent-product",
    ]);
  });

  it("clears template overrides and drafts on upgrade and rollback", async () => {
    const db = testDb();
    const installation = await installed(db, themeBucket());
    const cache = memoryThemeCache();

    await updateThemeSettings(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      settings: { "brand.color": "#abcdef" },
      mode: "draft",
    });
    await publishThemeTemplates(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      templates: {
        index: {
          key: "index",
          sections: [{ id: "stale-override", type: "hero" }],
        },
      },
      mode: "draft",
      knownSectionTypes: ["hero"],
    });
    await publishThemeTemplates(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      templates: {
        index: {
          key: "index",
          sections: [{ id: "stale-published", type: "hero" }],
        },
      },
      knownSectionTypes: ["hero"],
    });

    const second = await seedRelease(db, themeBucket(), "2.0.0");
    const upgraded = await upgradeTheme(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      releaseId: second.id,
      actorId: "user_1",
    });
    expect(upgraded.templateOverrides).toBeNull();
    expect(upgraded.draftTemplateOverrides).toBeNull();
    expect(upgraded.draftSettings).toBeNull();

    await updateThemeSettings(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      settings: { "brand.color": "#123456" },
      mode: "draft",
    });
    await publishThemeTemplates(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      templates: {
        index: {
          key: "index",
          sections: [{ id: "newer-override", type: "hero" }],
        },
      },
      knownSectionTypes: ["hero"],
    });

    const rolledBack = await rollbackTheme(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      actorId: "user_1",
    });
    expect(rolledBack.templateOverrides).toBeNull();
    expect(rolledBack.draftTemplateOverrides).toBeNull();
    expect(rolledBack.draftSettings).toBeNull();
  });

  it("discards drafts without touching published values", async () => {
    const db = testDb();
    const installation = await installed(db, themeBucket());
    const installationId = installation.id;
    const cache = memoryThemeCache();

    await publishThemeTemplates(db, cache, {
      storeId: STORE_ID,
      installationId,
      templates: {
        index: { key: "index", sections: [{ id: "draft", type: "hero" }] },
      },
      mode: "draft",
      knownSectionTypes: ["hero"],
    });

    const row = await discardThemeDraft(db, {
      storeId: STORE_ID,
      installationId,
    });
    expect(row.draftTemplateOverrides).toBeNull();
    expect(row.draftSettings).toBeNull();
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
