import type { PluginReleaseRow } from "@edgecart/commerce-core";
import {
  parsePluginManifest,
  type PluginManifest,
} from "@edgecart/plugin-sdk";

/**
 * Release rows are immutable, so a parsed manifest can be cached by release
 * id inside the isolate. This removes repeated JSON parsing from every cart
 * read, hook lookup and bridge call without making enable/disable or yank
 * stale (those still query the installation/release rows).
 */
const MAX_CACHED_MANIFESTS = 256;
const cache = new Map<string, PluginManifest>();

export function getReleaseManifest(
  release: Pick<PluginReleaseRow, "id" | "manifest">
): PluginManifest {
  const cached = cache.get(release.id);
  if (cached) {
    return cached;
  }
  const manifest = parsePluginManifest(release.manifest);
  if (cache.size >= MAX_CACHED_MANIFESTS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(release.id, manifest);
  return manifest;
}
