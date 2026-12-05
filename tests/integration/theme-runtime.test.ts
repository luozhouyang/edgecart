import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";

import {
  store,
  storeTheme,
  themeConsent,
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
  deactivateTheme,
  getStoreTheme,
  installTheme,
  listThemeInstallations,
  listThemeReleases,
  memoryThemeCache,
  rollbackTheme,
  uninstallTheme,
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

function themeBucket(): R2Bucket {
  return (env as unknown as { THEMES: R2Bucket }).THEMES;
}

interface SeedOptions {
  themeId?: string;
  version?: string;
  settings?: ThemeSettingField[];
  sections?: ThemeSectionInstance[];
  css?: string;
  runtime?: ThemeManifest["runtime"];
}

interface SeededRelease {
  release: Awaited<ReturnType<typeof createThemeRelease>>;
  manifest: ThemeManifest;
  files: ThemePackageFile[];
  report: Awaited<ReturnType<typeof validateThemePackage>>;
}

async function seedRelease(
  db: CommerceDatabase,
  r2: R2Bucket,
  options: SeedOptions = {}
): Promise<SeededRelease> {
  const themeId = options.themeId ?? "acme.bold";
  const version = options.version ?? "1.0.0";
  const manifest: ThemeManifest = {
    schemaVersion: 1,
    kind: "theme",
    id: themeId,
    name: `Theme ${themeId}`,
    version,
    engines: { edgecart: "^0.1.0" },
    runtime: options.runtime ?? "declarative",
    capabilities: [],
    allowedHosts: [],
    settings: options.settings ?? [],
    templates: ["index"],
    slots: [],
    assets: { css: "assets/theme.css", js: null },
  };
  const sections: ThemeSectionInstance[] = options.sections ?? [
    {
      id: "hero-main",
      type: "hero",
      settings: { title: "Welcome" },
    },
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
      bytes: encoder.encode(options.css ?? "body{color:#111}"),
    },
  ];
  const report = await validateThemePackage(files, {
    knownSectionTypes: ["hero", "plugin-slot"],
    knownSlots: ["product.reviews"],
  });
  if (!report.ok) {
    throw new Error(
      `Invalid seed theme: ${JSON.stringify(report.issues)}`
    );
  }
  const release = await createThemeRelease(db, r2, {
    storeId: STORE_ID,
    files,
    bundle: encoder.encode(`bundle:${themeId}@${version}`),
    report,
  });
  return { release, manifest, files, report };
}

async function installAndActivate(
  db: CommerceDatabase,
  r2: R2Bucket,
  themeId: string,
  version = "1.0.0"
) {
  const seeded = await seedRelease(db, r2, { themeId, version });
  const installation = await installTheme(db, {
    storeId: STORE_ID,
    releaseId: seeded.release.id,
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
  return { seeded, release: seeded.release, installation };
}

beforeEach(async () => {
  await resetDatabase();
  await testDb().insert(store).values({
    id: STORE_ID,
    name: "Theme store",
    handle: "theme-store",
  });
});

describe("theme runtime lifecycle", () => {
  it("installs, consents and activates a theme", async () => {
    const db = testDb();
    const cache = memoryThemeCache();
    const { release } = await seedRelease(db, themeBucket());

    const installation = await installTheme(db, {
      storeId: STORE_ID,
      releaseId: release.id,
      actorId: "user_1",
    });
    expect(installation.status).toBe("pending_consent");
    expect(installation.version).toBe("1.0.0");

    await acceptThemeConsent(db, {
      storeId: STORE_ID,
      installationId: installation.id,
      actorId: "user_1",
    });
    const [installed] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, installation.id));
    expect(installed?.status).toBe("installed");

    await activateTheme(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      actorId: "user_1",
    });

    const pointer = await getStoreTheme(db, STORE_ID);
    expect(pointer?.installationId).toBe(installation.id);
    expect(pointer?.previousInstallationId).toBeNull();
    const [active] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, installation.id));
    expect(active?.status).toBe("active");

    expect(await listThemeReleases(db, STORE_ID)).toHaveLength(1);
    expect(await listThemeInstallations(db, STORE_ID)).toHaveLength(1);
  });

  it("switching themes keeps exactly one active installation", async () => {
    const db = testDb();
    const cache = memoryThemeCache();
    const first = await installAndActivate(db, themeBucket(), "acme.alpha");
    const second = await installAndActivate(db, themeBucket(), "acme.beta");

    const [old] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, first.installation.id));
    const [next] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, second.installation.id));
    expect(old?.status).toBe("inactive");
    expect(next?.status).toBe("active");

    const pointer = await getStoreTheme(db, STORE_ID);
    expect(pointer?.installationId).toBe(second.installation.id);
    expect(pointer?.previousInstallationId).toBe(first.installation.id);

    const rows = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.storeId, STORE_ID));
    expect(rows.filter((row) => row.status === "active")).toHaveLength(1);
  });

  it("rejects activation across stores", async () => {
    const db = testDb();
    await db.insert(store).values({
      id: "str_other",
      name: "Other store",
      handle: "other-store",
    });
    const { release } = await seedRelease(db, themeBucket());
    const installation = await installTheme(db, {
      storeId: STORE_ID,
      releaseId: release.id,
    });

    await expect(
      activateTheme(db, memoryThemeCache(), {
        storeId: "str_other",
        installationId: installation.id,
        actorId: "user_1",
      })
    ).rejects.toThrow(/not found/);
  });

  it("upgrades and rolls back an installation", async () => {
    const db = testDb();
    const cache = memoryThemeCache();
    const first = await installAndActivate(db, themeBucket(), "acme.bold");
    const second = await seedRelease(db, themeBucket(), {
      themeId: "acme.bold",
      version: "2.0.0",
    });

    const upgraded = await upgradeTheme(db, cache, {
      storeId: STORE_ID,
      installationId: first.installation.id,
      releaseId: second.release.id,
      actorId: "user_1",
    });
    expect(upgraded.version).toBe("2.0.0");
    expect(upgraded.previousReleaseId).toBe(first.release.id);
    expect(upgraded.previousVersion).toBe("1.0.0");

    const rolledBack = await rollbackTheme(db, cache, {
      storeId: STORE_ID,
      installationId: first.installation.id,
      actorId: "user_1",
    });
    expect(rolledBack.version).toBe("1.0.0");
    expect(rolledBack.previousReleaseId).toBe(second.release.id);
  });

  it("deactivates and uninstalls a theme", async () => {
    const db = testDb();
    const cache = memoryThemeCache();
    const { installation } = await installAndActivate(
      db,
      themeBucket(),
      "acme.bold"
    );

    await deactivateTheme(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      actorId: "user_1",
    });
    expect(await getStoreTheme(db, STORE_ID)).toBeNull();

    await activateTheme(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      actorId: "user_1",
    });
    await uninstallTheme(db, cache, {
      storeId: STORE_ID,
      installationId: installation.id,
      actorId: "user_1",
    });
    expect(await getStoreTheme(db, STORE_ID)).toBeNull();
    const [row] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, installation.id));
    expect(row?.deletedAt).not.toBeNull();
    expect(await listThemeInstallations(db, STORE_ID)).toHaveLength(0);

    const replacement = await installTheme(db, {
      storeId: STORE_ID,
      releaseId: (await listThemeReleases(db, STORE_ID))[0]!.id,
    });
    expect(replacement.id).not.toBe(installation.id);
  });

  it("refuses activation before consent", async () => {
    const db = testDb();
    const { release } = await seedRelease(db, themeBucket());
    const installation = await installTheme(db, {
      storeId: STORE_ID,
      releaseId: release.id,
    });
    await expect(
      activateTheme(db, memoryThemeCache(), {
        storeId: STORE_ID,
        installationId: installation.id,
        actorId: "user_1",
      })
    ).rejects.toThrow(/consent/);
    const [pointer] = await db
      .select()
      .from(storeTheme)
      .where(eq(storeTheme.storeId, STORE_ID));
    expect(pointer).toBeUndefined();
  });

  it("rejects a second install of the same theme at a different release", async () => {
    const db = testDb();
    const first = await seedRelease(db, themeBucket(), {
      themeId: "acme.bold",
      version: "1.0.0",
    });
    const second = await seedRelease(db, themeBucket(), {
      themeId: "acme.bold",
      version: "2.0.0",
    });
    const installation = await installTheme(db, {
      storeId: STORE_ID,
      releaseId: first.release.id,
    });

    const repeated = await installTheme(db, {
      storeId: STORE_ID,
      releaseId: first.release.id,
    });
    expect(repeated.id).toBe(installation.id);

    await expect(
      installTheme(db, {
        storeId: STORE_ID,
        releaseId: second.release.id,
      })
    ).rejects.toMatchObject({ code: "theme_release_conflict" });
  });

  it("rejects a non-declarative runtime in phase 1", async () => {
    const db = testDb();
    const { release } = await seedRelease(db, themeBucket(), {
      runtime: "sandboxed",
    });
    await expect(
      installTheme(db, { storeId: STORE_ID, releaseId: release.id })
    ).rejects.toMatchObject({ code: "theme_runtime_unsupported" });
  });

  it("rejects upgrading across themes", async () => {
    const db = testDb();
    const cache = memoryThemeCache();
    const first = await installAndActivate(db, themeBucket(), "acme.bold");
    const other = await seedRelease(db, themeBucket(), {
      themeId: "acme.other",
      version: "2.0.0",
    });

    await expect(
      upgradeTheme(db, cache, {
        storeId: STORE_ID,
        installationId: first.installation.id,
        releaseId: other.release.id,
        actorId: "user_1",
      })
    ).rejects.toMatchObject({ code: "theme_release_conflict" });
  });

  it("records one consent row for concurrent acceptances", async () => {
    const db = testDb();
    const { release } = await seedRelease(db, themeBucket());
    const installation = await installTheme(db, {
      storeId: STORE_ID,
      releaseId: release.id,
    });

    await Promise.all([
      acceptThemeConsent(db, {
        storeId: STORE_ID,
        installationId: installation.id,
        actorId: "user_1",
      }),
      acceptThemeConsent(db, {
        storeId: STORE_ID,
        installationId: installation.id,
        actorId: "user_2",
      }),
    ]);

    const consents = await db
      .select()
      .from(themeConsent)
      .where(eq(themeConsent.installationId, installation.id));
    expect(consents).toHaveLength(1);
    const [row] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, installation.id));
    expect(row?.status).toBe("installed");
  });

  it("does not demote an active installation on repeated consent", async () => {
    const db = testDb();
    const cache = memoryThemeCache();
    const { installation } = await installAndActivate(
      db,
      themeBucket(),
      "acme.bold"
    );

    await acceptThemeConsent(db, {
      storeId: STORE_ID,
      installationId: installation.id,
      actorId: "user_1",
    });
    await acceptThemeConsent(db, {
      storeId: STORE_ID,
      installationId: installation.id,
      actorId: "user_1",
    });

    const [row] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, installation.id));
    expect(row?.status).toBe("active");
    const consents = await db
      .select()
      .from(themeConsent)
      .where(eq(themeConsent.installationId, installation.id));
    expect(consents).toHaveLength(1);
  });

  it("records fresh consent when an upgrade changes the trust hash", async () => {
    const db = testDb();
    const cache = memoryThemeCache();
    const first = await installAndActivate(db, themeBucket(), "acme.bold");
    const second = await seedRelease(db, themeBucket(), {
      themeId: "acme.bold",
      version: "2.0.0",
      settings: [
        {
          type: "text",
          name: "brand.tagline",
          label: "Tagline",
          default: "Hello",
        },
      ],
    });
    expect(second.release.trustHash).not.toBe(first.release.trustHash);

    await upgradeTheme(db, cache, {
      storeId: STORE_ID,
      installationId: first.installation.id,
      releaseId: second.release.id,
      actorId: "user_2",
    });

    const consents = await db
      .select()
      .from(themeConsent)
      .where(eq(themeConsent.installationId, first.installation.id));
    expect(consents).toHaveLength(2);
    const latest = consents.find(
      (consent) => consent.releaseId === second.release.id
    );
    expect(latest?.trustHash).toBe(second.release.trustHash);
    expect(latest?.acceptedBy).toBe("user_2");
  });

  it("does not persist a release when its asset rows fail", async () => {
    const db = testDb();
    const bucket = themeBucket();
    const seeded = await seedRelease(db, bucket);
    const manifest = { ...seeded.manifest, version: "2.0.0" };
    const files = [
      {
        path: "theme.json",
        bytes: encoder.encode(JSON.stringify(manifest)),
      },
      seeded.files[1]!,
      seeded.files[2]!,
    ];
    const report = await validateThemePackage(files, {
      knownSectionTypes: ["hero", "plugin-slot"],
      knownSlots: ["product.reviews"],
    });
    expect(report.ok).toBe(true);
    const assetsBefore = await bucket.list({
      prefix: `theme-assets/${STORE_ID}/`,
    });

    await expect(
      createThemeRelease(db, bucket, {
        storeId: STORE_ID,
        files: [files[0]!, files[1]!, files[1]!],
        bundle: encoder.encode("duplicate-assets"),
        report,
      })
    ).rejects.toThrow();

    const rows = await db
      .select()
      .from(themeRelease)
      .where(eq(themeRelease.version, "2.0.0"));
    expect(rows).toHaveLength(0);

    const assetsAfter = await bucket.list({
      prefix: `theme-assets/${STORE_ID}/`,
    });
    expect(assetsAfter.objects).toHaveLength(assetsBefore.objects.length);
  });

  it("refuses rollback when there is no previous release", async () => {
    const db = testDb();
    const { installation } = await installAndActivate(
      db,
      themeBucket(),
      "acme.bold"
    );
    await expect(
      rollbackTheme(db, memoryThemeCache(), {
        storeId: STORE_ID,
        installationId: installation.id,
        actorId: "user_1",
      })
    ).rejects.toMatchObject({ code: "theme_not_installed" });
  });
});
