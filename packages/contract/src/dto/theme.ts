/** Dates cross the HTTP boundary as ISO strings; older mocks may use numbers. */
export type ThemeDateValue = string | number;

export interface ThemeBuiltinSummaryDTO {
  id: string;
  name: string;
  version: string;
}

export interface ThemeReleaseDTO {
  id: string;
  storeId: string;
  themeId: string;
  version: string;
  manifest: Record<string, unknown>;
  templates: Record<string, unknown>;
  trustHash: string;
  manifestHash: string;
  bundleKey: string;
  bundleHash: string;
  signature: string | null;
  reviewStatus: string;
  publishedAt: ThemeDateValue;
  yankedAt: ThemeDateValue | null;
}

export interface ThemeInstallationDTO {
  id: string;
  storeId: string;
  releaseId: string;
  previousReleaseId: string | null;
  themeId: string;
  version: string;
  previousVersion: string | null;
  status: string;
  grantedCapabilities: string[];
  trustHash: string;
  settings: Record<string, unknown>;
  draftSettings: Record<string, unknown> | null;
  templateOverrides: Record<string, unknown> | null;
  draftTemplateOverrides: Record<string, unknown> | null;
  installedBy: string | null;
  lastError: string | null;
  deletedAt: ThemeDateValue | null;
  createdAt: ThemeDateValue;
  updatedAt: ThemeDateValue;
}

export interface ThemeCatalogDTO {
  builtin: ThemeBuiltinSummaryDTO | null;
  releases: ThemeReleaseDTO[];
  installations: ThemeInstallationDTO[];
  activeInstallationId: string | null;
}

export interface ThemePreviewDTO {
  token: string;
  url: string;
}
