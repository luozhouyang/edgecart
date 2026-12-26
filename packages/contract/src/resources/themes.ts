import type {
  ThemeCatalogDTO,
  ThemeInstallationDTO,
  ThemePreviewDTO,
  ThemeReleaseDTO,
} from "../dto/theme";

export interface ThemeUploadDTO<TReport = unknown> {
  release: ThemeReleaseDTO | null;
  report: TReport;
}

export interface ThemeSettingsRequest {
  settings: Record<string, unknown>;
  mode: "draft" | "publish";
}

export interface ThemeTemplatesRequest {
  templates: Record<string, unknown>;
  mode: "draft" | "publish";
}

export interface AdminThemesResource {
  list(): Promise<ThemeCatalogDTO>;
  upload<TReport = unknown>(bytes: ArrayBuffer): Promise<ThemeUploadDTO<TReport>>;
  install(releaseId: string): Promise<ThemeInstallationDTO>;
  consent(installationId: string): Promise<void>;
  upgrade(installationId: string, releaseId: string): Promise<ThemeInstallationDTO>;
  rollback(installationId: string): Promise<ThemeInstallationDTO>;
  activate(installationId: string): Promise<void>;
  deactivate(installationId: string): Promise<void>;
  uninstall(installationId: string): Promise<void>;
  updateSettings(
    installationId: string,
    input: ThemeSettingsRequest
  ): Promise<ThemeInstallationDTO>;
  publishTemplates(
    installationId: string,
    input: ThemeTemplatesRequest
  ): Promise<ThemeInstallationDTO>;
  discardDraft(installationId: string): Promise<ThemeInstallationDTO>;
  preview(
    installationId: string,
    mode?: "published" | "draft"
  ): Promise<ThemePreviewDTO>;
}
