import type {
  MarketplaceConnectPollDTO,
  MarketplaceConnectStartDTO,
  MarketplaceConnectionDTO,
  MarketplaceUpdateDTO,
} from "../dto/marketplace";
import type { PluginInstallationDTO } from "../dto/plugin";

export interface MarketplaceCatalogQueryDTO {
  q?: string;
  limit?: number;
  cursor?: string;
  sort?: string;
  channel?: "stable" | "prerelease";
  category?: string;
  tag?: string;
  compat?: string;
}

export interface MarketplaceCatalogPageDTO<TItem = unknown> {
  items: TItem[];
  next_cursor: string | null;
}

export interface MarketplaceConnectStartRequest {
  scopes?: string[];
}

export interface MarketplaceConnectionUpdateRequest {
  telemetryEnabled?: boolean;
  syncIntervalMinutes?: number;
}

export interface MarketplaceInstallRequest {
  marketplaceReleaseId: string;
  trustHash: string;
  grantedCapabilities: string[];
}

export interface MarketplaceInstallResultDTO {
  pluginReleaseId: string;
  pluginInstallation: PluginInstallationDTO;
}

export interface MarketplaceUpdateApplyRequest {
  trustHash: string;
  grantedCapabilities: string[];
}

export interface AdminMarketplaceResource {
  getConnection(): Promise<MarketplaceConnectionDTO | null>;
  startConnect(
    input?: MarketplaceConnectStartRequest
  ): Promise<MarketplaceConnectStartDTO>;
  pollConnect(): Promise<MarketplaceConnectPollDTO>;
  cancelConnect(): Promise<void>;
  disconnect(): Promise<void>;
  updateConnection(
    input: MarketplaceConnectionUpdateRequest
  ): Promise<MarketplaceConnectionDTO>;
  catalog<TItem = unknown>(
    query?: MarketplaceCatalogQueryDTO
  ): Promise<MarketplaceCatalogPageDTO<TItem>>;
  getPlugin<TPlugin = unknown>(pluginId: string): Promise<TPlugin>;
  preflight<TPreflight = unknown>(remoteReleaseId: string): Promise<TPreflight>;
  install(input: MarketplaceInstallRequest): Promise<MarketplaceInstallResultDTO>;
  listUpdates(): Promise<MarketplaceUpdateDTO[]>;
  checkUpdates(): Promise<MarketplaceUpdateDTO[]>;
  applyUpdate(
    pluginId: string,
    input: MarketplaceUpdateApplyRequest
  ): Promise<PluginInstallationDTO>;
  dismissUpdate(pluginId: string): Promise<void>;
}
