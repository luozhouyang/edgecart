import { sha256Hex, stableStringify } from "@edgecart/infra";
import type { ThemeManifest } from "./manifest";
import type { ThemeSettingField } from "./settings";

export interface ThemeTrustContract {
  capabilities: string[];
  allowedHosts: string[];
  runtime: string;
  templates: string[];
  slots: string[];
  extends: string | null;
  assets: { css: string; js: null };
  settings: ThemeSettingField[];
  limits?: ThemeManifest["limits"];
}

export function themeTrustContract(
  manifest: ThemeManifest
): ThemeTrustContract {
  return {
    capabilities: [...manifest.capabilities].sort(),
    allowedHosts: [...manifest.allowedHosts].sort(),
    runtime: manifest.runtime,
    templates: [...manifest.templates].sort(),
    slots: [...manifest.slots].sort(),
    extends: manifest.extends ?? null,
    assets: manifest.assets,
    settings: manifest.settings,
    ...(manifest.limits ? { limits: manifest.limits } : {}),
  };
}

async function hash(value: unknown): Promise<string> {
  return sha256Hex(
    new TextEncoder().encode(stableStringify(value))
  );
}

export function computeThemeTrustHash(
  manifest: ThemeManifest
): Promise<string> {
  return hash(themeTrustContract(manifest));
}

export function computeThemeManifestHash(
  manifest: ThemeManifest
): Promise<string> {
  return hash(manifest);
}
