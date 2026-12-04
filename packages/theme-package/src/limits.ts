export interface ThemePackageLimits {
  maxCompressedBytes: number;
  maxUncompressedBytes: number;
  maxFiles: number;
  maxFileBytes: number;
  maxManifestBytes: number;
}

export const THEME_PACKAGE_LIMITS: ThemePackageLimits = {
  maxCompressedBytes: 10 * 1024 * 1024,
  maxUncompressedBytes: 50 * 1024 * 1024,
  maxFiles: 250,
  maxFileBytes: 2 * 1024 * 1024,
  maxManifestBytes: 256 * 1024,
};
