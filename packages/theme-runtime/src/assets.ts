import { and, eq } from "drizzle-orm";
import {
  themeAsset,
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

  const object = await r2.get(asset.r2Key);
  if (!object) return null;

  return {
    bytes: new Uint8Array(await object.arrayBuffer()),
    contentType: asset.contentType,
    etag: object.httpEtag,
  };
}
