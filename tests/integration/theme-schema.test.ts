import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import {
  store,
  storeTheme,
  themeAsset,
  themeConsent,
  themeInstallation,
  themeRelease,
} from "../../packages/commerce/src/index.ts";
import { resetDatabase, testDb } from "./helpers";

describe("theme schema", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("stores releases, assets, installations, consent and a single active pointer", async () => {
    const db = testDb();

    await db.insert(store).values({
      id: "str_theme",
      name: "Theme store",
      handle: "theme-store",
    });
    await db.insert(themeRelease).values({
      id: "threl_1",
      storeId: "str_theme",
      themeId: "acme.bold",
      version: "1.0.0",
      manifest: { id: "acme.bold", version: "1.0.0" },
      templates: { index: { key: "index", sections: [] } },
      trustHash: "a".repeat(64),
      manifestHash: "b".repeat(64),
      bundleKey: "theme-bundles/x.zip",
      bundleHash: "c".repeat(64),
    });
    await db.insert(themeAsset).values({
      id: "thasset_1",
      releaseId: "threl_1",
      path: "templates/index.json",
      contentType: "application/json",
      size: 42,
      hash: "d".repeat(64),
      r2Key: "themes/str_theme/threl_1/templates/index.json",
    });
    await db.insert(themeInstallation).values({
      id: "thinst_1",
      storeId: "str_theme",
      releaseId: "threl_1",
      themeId: "acme.bold",
      version: "1.0.0",
      status: "installed",
      grantedCapabilities: ["catalog:read"],
      trustHash: "a".repeat(64),
      settings: {},
    });
    await db.insert(themeConsent).values({
      id: "thcons_1",
      installationId: "thinst_1",
      releaseId: "threl_1",
      capabilities: ["catalog:read"],
      trustHash: "a".repeat(64),
      acceptedBy: "user_admin",
    });
    await db.insert(storeTheme).values({
      storeId: "str_theme",
      installationId: "thinst_1",
    });

    const [release] = await db
      .select()
      .from(themeRelease)
      .where(eq(themeRelease.id, "threl_1"));
    expect(release?.themeId).toBe("acme.bold");
    expect(release?.manifest).toEqual({ id: "acme.bold", version: "1.0.0" });
    expect(release?.reviewStatus).toBe("approved");

    const [asset] = await db
      .select()
      .from(themeAsset)
      .where(eq(themeAsset.releaseId, "threl_1"));
    expect(asset?.path).toBe("templates/index.json");
    expect(asset?.r2Key).toBe(
      "themes/str_theme/threl_1/templates/index.json"
    );

    const [installation] = await db
      .select()
      .from(themeInstallation)
      .where(eq(themeInstallation.id, "thinst_1"));
    expect(installation?.status).toBe("installed");
    expect(installation?.grantedCapabilities).toEqual(["catalog:read"]);

    const [consent] = await db
      .select()
      .from(themeConsent)
      .where(eq(themeConsent.installationId, "thinst_1"));
    expect(consent?.acceptedBy).toBe("user_admin");

    const [row] = await db
      .select()
      .from(storeTheme)
      .where(eq(storeTheme.storeId, "str_theme"));
    expect(row?.installationId).toBe("thinst_1");
  });
});
