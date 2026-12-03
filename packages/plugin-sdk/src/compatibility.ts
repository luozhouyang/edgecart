import type { PluginManifest } from "./manifest";
import { PluginManifestError } from "./manifest";
import { isValidSemverRange, satisfiesRange } from "./semver";

/**
 * Platform compatibility contract for a plugin manifest.
 *
 * A missing `engines.edgecart` keeps older manifests installable; a declared
 * range must be valid and must include the host version. Marketplace imports
 * and install/upgrade paths should call this before accepting a release.
 */
export function isEdgecartCompatible(
  manifest: Pick<PluginManifest, "engines">,
  edgecartVersion: string
): boolean {
  const range = manifest.engines?.edgecart;
  if (range === undefined || range === "") return true;
  if (!isValidSemverRange(range)) return false;
  return satisfiesRange(edgecartVersion, range);
}

export function assertEdgecartCompatible(
  manifest: Pick<PluginManifest, "engines">,
  edgecartVersion: string
): void {
  if (!isEdgecartCompatible(manifest, edgecartVersion)) {
    throw new PluginManifestError(
      `engines.edgecart: ${manifest.engines?.edgecart ?? "(missing)"} does not accept EdgeCart ${edgecartVersion}`
    );
  }
}
