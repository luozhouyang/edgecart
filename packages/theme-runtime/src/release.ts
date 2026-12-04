import { and, desc, eq, isNull } from "drizzle-orm";
import {
  ID_PREFIX,
  isUniqueViolation,
  newId,
  storeTheme,
  themeAsset,
  themeInstallation,
  themeRelease,
  type CommerceDatabase,
  type StoreThemeRow,
  type ThemeInstallationRow,
  type ThemeReleaseRow,
} from "@edgecart/commerce-core";
import { sha256Hex } from "@edgecart/infra";
import type {
  ThemePackageFile,
  ThemeValidationReport,
} from "@edgecart/theme-package";
import { ThemeError } from "./errors";

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

function contentTypeFor(path: string): string {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  return (
    CONTENT_TYPES[path.slice(dot).toLowerCase()] ?? "application/octet-stream"
  );
}

export interface CreateThemeReleaseInput {
  storeId: string;
  files: readonly ThemePackageFile[];
  bundle: Uint8Array;
  report: ThemeValidationReport;
}

export async function createThemeRelease(
  db: CommerceDatabase,
  r2: R2Bucket,
  input: CreateThemeReleaseInput
): Promise<ThemeReleaseRow> {
  const report = input.report;
  if (
    !report.ok ||
    report.manifest === undefined ||
    report.templates === undefined ||
    report.hashes === undefined
  ) {
    throw new ThemeError(
      "theme_invalid_package",
      "Theme package must pass validation before it can be released"
    );
  }
  const manifest = report.manifest;
  const templates = report.templates;
  const hashes = report.hashes;

  const [conflictingRelease] = await db
    .select({ id: themeRelease.id })
    .from(themeRelease)
    .where(
      and(
        eq(themeRelease.storeId, input.storeId),
        eq(themeRelease.themeId, manifest.id),
        eq(themeRelease.version, manifest.version)
      )
    )
    .limit(1);
  if (conflictingRelease) {
    throw new ThemeError(
      "theme_release_conflict",
      `Theme release ${manifest.id}@${manifest.version} already exists`
    );
  }

  const releaseId = newId(ID_PREFIX.themeRelease);
  const bundleHash = await sha256Hex(input.bundle);
  const bundleKey = `theme-bundles/${input.storeId}/${bundleHash}.zip`;
  await r2.put(bundleKey, input.bundle, {
    httpMetadata: { contentType: "application/zip" },
  });

  const assets: Array<typeof themeAsset.$inferInsert> = [];
  for (const file of input.files) {
    const contentType = contentTypeFor(file.path);
    const r2Key = `theme-assets/${input.storeId}/${releaseId}/${file.path}`;
    await r2.put(r2Key, file.bytes, {
      httpMetadata: { contentType },
    });
    assets.push({
      id: newId(ID_PREFIX.themeAsset),
      releaseId,
      path: file.path,
      contentType,
      size: file.bytes.byteLength,
      hash: await sha256Hex(file.bytes),
      r2Key,
    });
  }

  let release: ThemeReleaseRow | undefined;
  try {
    [release] = await db
      .insert(themeRelease)
      .values({
        id: releaseId,
        storeId: input.storeId,
        themeId: manifest.id,
        version: manifest.version,
        manifest: manifest as unknown as Record<string, unknown>,
        templates: templates as unknown as Record<string, unknown>,
        trustHash: hashes.trust,
        manifestHash: hashes.manifest,
        bundleKey,
        bundleHash,
        reviewStatus: "approved",
      })
      .returning();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ThemeError(
        "theme_release_conflict",
        `Theme release ${manifest.id}@${manifest.version} already exists`
      );
    }
    throw error;
  }
  if (!release) {
    throw new ThemeError(
      "theme_invalid_package",
      "Failed to persist theme release"
    );
  }

  if (assets.length > 0) {
    await db.insert(themeAsset).values(assets);
  }
  return release;
}

export async function listThemeReleases(
  db: CommerceDatabase,
  storeId: string
): Promise<ThemeReleaseRow[]> {
  return await db
    .select()
    .from(themeRelease)
    .where(eq(themeRelease.storeId, storeId))
    .orderBy(desc(themeRelease.publishedAt))
    .limit(100);
}

export async function listThemeInstallations(
  db: CommerceDatabase,
  storeId: string
): Promise<ThemeInstallationRow[]> {
  return await db
    .select()
    .from(themeInstallation)
    .where(
      and(
        eq(themeInstallation.storeId, storeId),
        isNull(themeInstallation.deletedAt)
      )
    )
    .orderBy(desc(themeInstallation.createdAt))
    .limit(100);
}

export async function getStoreTheme(
  db: CommerceDatabase,
  storeId: string
): Promise<StoreThemeRow | null> {
  const [row] = await db
    .select()
    .from(storeTheme)
    .where(eq(storeTheme.storeId, storeId))
    .limit(1);
  return row ?? null;
}

export async function requireRelease(
  db: CommerceDatabase,
  storeId: string,
  releaseId: string
): Promise<ThemeReleaseRow> {
  const [release] = await db
    .select()
    .from(themeRelease)
    .where(
      and(
        eq(themeRelease.id, releaseId),
        eq(themeRelease.storeId, storeId)
      )
    )
    .limit(1);
  if (!release) {
    throw new ThemeError("release_not_found", "Theme release not found");
  }
  return release;
}
