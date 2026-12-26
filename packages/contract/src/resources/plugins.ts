import type { PluginSettings } from "../common/data";
import type {
  PluginInstallationDTO,
  PluginInvocationDTO,
  PluginReleaseDTO,
} from "../dto/plugin";

export interface PluginAdminQueryDTO {
  cursor?: string;
  sort?: string;
  direction?: "asc" | "desc";
  filters?: Record<string, string | number | boolean>;
}

export interface PluginAdminActionRequest {
  type: "block_action" | "form_submit";
  action_id: string;
  block_id?: string;
  value?: unknown;
  values?: Record<string, string | number | boolean | string[] | null>;
  page: string;
  query?: PluginAdminQueryDTO;
}

export interface PluginAdminConsoleResource {
  page<T = unknown>(
    installId: string,
    page: string,
    query?: PluginAdminQueryDTO
  ): Promise<T>;
  action<T = unknown>(
    installId: string,
    input: PluginAdminActionRequest
  ): Promise<T>;
}

export interface InstallPluginRequest {
  releaseId: string;
  trustHash: string;
  grantedCapabilities: string[];
}

export interface PluginCatalogDTO {
  pluginReleases: PluginReleaseDTO[];
  pluginInstallations: PluginInstallationDTO[];
}

export interface AdminPluginsResource {
  list(): Promise<PluginCatalogDTO>;
  install(input: InstallPluginRequest): Promise<PluginInstallationDTO>;
  getInstallation(id: string): Promise<PluginInstallationDTO>;
  setEnabled(id: string, enabled: boolean): Promise<PluginInstallationDTO>;
  updateSettings(
    id: string,
    settings: PluginSettings
  ): Promise<PluginInstallationDTO>;
  uninstall(id: string): Promise<PluginInstallationDTO>;
  listInvocations(id: string, limit?: number): Promise<PluginInvocationDTO[]>;
  admin: PluginAdminConsoleResource;
}
