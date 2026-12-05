import { and, eq, isNull, or } from "drizzle-orm";
import {
  themeAsset,
  themeInstallation,
  themeRelease,
  type CommerceDatabase,
} from "@edgecart/commerce-core";

export interface ThemeAssetResult {
  bytes: Uint8Array;
  contentType: string;
  etag: string;
}

export interface ServeThemeAssetInput {
  storeId: string;
  releaseId: string;
  path: string;
}

export async function serveThemeAsset(
  db: CommerceDatabase,
  r2: R2Bucket,
  input: ServeThemeAssetInput
): Promise<ThemeAssetResult | null> {
  const [release] = await db
    .select()
    .from(themeRelease)
    .where(
      and(
        eq(themeRelease.id, input.releaseId),
        eq(themeRelease.storeId, input.storeId)
      )
    )
    .limit(1);
  if (!release) return null;

  const [asset] = await db
    .select()
    .from(themeAsset)
    .where(
      and(
        eq(themeAsset.releaseId, input.releaseId),
        eq(themeAsset.path, input.path)
      )
    )
    .limit(1);
  if (!asset) return null;

  // Only releases that an installation currently references (the active
  // release or its rollback target) are publicly served. Static preview
  // images remain readable so the admin can show an uploaded release before
  // installation; scripts, styles, and fonts stay private.
  if (!asset.contentType.startsWith("image/")) {
    const [installation] = await db
      .select({ id: themeInstallation.id })
      .from(themeInstallation)
      .where(
        and(
          eq(themeInstallation.storeId, input.storeId),
          isNull(themeInstallation.deletedAt),
          or(
            eq(themeInstallation.releaseId, input.releaseId),
            eq(themeInstallation.previousReleaseId, input.releaseId)
          )
        )
      )
      .limit(1);
    if (!installation) return null;
  }

  const object = await r2.get(asset.r2Key);
  if (!object) return null;

  return {
    bytes: new Uint8Array(await object.arrayBuffer()),
    contentType: asset.contentType,
    etag: object.httpEtag,
  };
}
