import type {
  AdminMarketplaceResource,
  MarketplaceCatalogPageDTO,
  MarketplaceCatalogQueryDTO,
  MarketplaceConnectPollDTO,
  MarketplaceConnectStartDTO,
  MarketplaceConnectionDTO,
  MarketplaceInstallResultDTO,
  MarketplaceUpdateDTO,
  PluginInstallationDTO,
} from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

const BASE = "/marketplace";

export function createMarketplaceResource(
  request: AdminRequest
): AdminMarketplaceResource {
  return {
    async getConnection() {
      const body = await request<{
        marketplaceConnection: MarketplaceConnectionDTO | null;
      }>(`${BASE}/connection`);
      return body.marketplaceConnection;
    },

    async startConnect(input) {
      const body = await request<{
        marketplaceConnectAttempt: MarketplaceConnectStartDTO;
      }>(`${BASE}/connect/start`, { method: "POST", body: input ?? {} });
      return body.marketplaceConnectAttempt;
    },

    async pollConnect() {
      const body = await request<{
        marketplaceConnect: MarketplaceConnectPollDTO;
      }>(`${BASE}/connect/poll`, { method: "POST", body: {} });
      return body.marketplaceConnect;
    },

    async cancelConnect() {
      await request<{ ok?: boolean }>(`${BASE}/connect/cancel`, {
        method: "POST",
        body: {},
      });
    },

    async disconnect() {
      await request<{ ok?: boolean }>(`${BASE}/disconnect`, {
        method: "POST",
        body: {},
      });
    },

    async updateConnection(input) {
      const body = await request<{
        marketplaceConnection: MarketplaceConnectionDTO;
      }>(`${BASE}/connection`, { method: "PATCH", body: input });
      return body.marketplaceConnection;
    },

    async catalog<TItem = unknown>(query?: MarketplaceCatalogQueryDTO) {
      return await request<MarketplaceCatalogPageDTO<TItem>>(
        withQuery(`${BASE}/catalog`, {
          q: query?.q,
          limit: query?.limit,
          cursor: query?.cursor,
          sort: query?.sort,
          channel: query?.channel,
          category: query?.category,
          tag: query?.tag,
          compat: query?.compat,
        })
      );
    },

    async getPlugin<TPlugin = unknown>(pluginId: string) {
      const body = await request<{ marketplacePlugin: TPlugin }>(
        `${BASE}/plugins/${segment(pluginId)}`
      );
      return body.marketplacePlugin;
    },

    async preflight<TPreflight = unknown>(remoteReleaseId: string) {
      const body = await request<{ marketplaceRelease: TPreflight }>(
        `${BASE}/releases/${segment(remoteReleaseId)}`
      );
      return body.marketplaceRelease;
    },

    async install(input) {
      return await request<MarketplaceInstallResultDTO>(`${BASE}/installs`, {
        method: "POST",
        body: input,
      });
    },

    async listUpdates() {
      const body = await request<{ marketplaceUpdates: MarketplaceUpdateDTO[] }>(
        `${BASE}/updates`
      );
      return body.marketplaceUpdates;
    },

    async checkUpdates() {
      const body = await request<{ marketplaceUpdates: MarketplaceUpdateDTO[] }>(
        `${BASE}/updates/check`,
        { method: "POST", body: {} }
      );
      return body.marketplaceUpdates;
    },

    async applyUpdate(pluginId: string, input) {
      const body = await request<{ pluginInstallation: PluginInstallationDTO }>(
        `${BASE}/updates/${segment(pluginId)}/apply`,
        { method: "POST", body: input }
      );
      return body.pluginInstallation;
    },

    async dismissUpdate(pluginId: string) {
      await request<{ ok?: boolean }>(
        `${BASE}/updates/${segment(pluginId)}/dismiss`,
        { method: "POST", body: {} }
      );
    },
  };
}
