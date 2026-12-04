import type {
  ThemeManifest,
  ThemeTemplate,
  ThemeTemplateKey,
} from "@edgecart/theme-sdk";

export interface ActiveTheme {
  source: "builtin" | "installed";
  installationId: string | null;
  releaseId: string | null;
  themeId: string;
  version: string;
  manifest: ThemeManifest;
  settings: Record<string, unknown>;
  templates: Partial<Record<ThemeTemplateKey, ThemeTemplate>>;
  assetBaseUrl: string;
}

export interface ThemeCache {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface ThemePreviewClaims {
  v: 1;
  storeId: string;
  installationId: string;
  releaseId: string;
  exp: number;
  draft?: boolean;
}
