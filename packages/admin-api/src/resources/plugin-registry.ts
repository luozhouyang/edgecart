import type {
  AdminPluginRegistryResource,
  CreatedPluginPublisherKeyDTO,
  PluginInstallationDTO,
  PluginPublisherDTO,
  PluginPublisherKeyDTO,
  PluginPublisherWithKeysDTO,
  PluginRegistryReleasePageDTO,
  PluginRegistryUsageDTO,
  PluginReviewDecisionDTO,
  UpgradePluginInstallRequest,
} from "@edgecart/contract";
import type { AdminRequest } from "../client";
import { segment, withQuery } from "./_query";

const BASE = "/plugin-registry";

function publisherPath(id: string): string {
  return `${BASE}/publishers/${segment(id)}`;
}

function reviewBody(note: string | undefined): { note?: string } {
  return note ? { note } : {};
}

export function createPluginRegistryResource(
  request: AdminRequest
): AdminPluginRegistryResource {
  return {
    async listPublishers() {
      const body = await request<{ publishers: PluginPublisherWithKeysDTO[] }>(
        `${BASE}/publishers`
      );
      return body.publishers;
    },

    async createPublisher(input) {
      const body = await request<{ publisher: PluginPublisherDTO }>(
        `${BASE}/publishers`,
        { method: "POST", body: input }
      );
      return body.publisher;
    },

    async createPublisherKey(publisherId: string, name: string) {
      return await request<CreatedPluginPublisherKeyDTO>(
        `${publisherPath(publisherId)}/keys`,
        { method: "POST", body: { name } }
      );
    },

    async suspendPublisher(publisherId: string) {
      const body = await request<{ publisher: PluginPublisherDTO }>(
        publisherPath(publisherId),
        { method: "DELETE" }
      );
      return body.publisher;
    },

    async revokePublisherKey(publisherId: string, keyId: string) {
      const body = await request<{ publisherKey: PluginPublisherKeyDTO }>(
        `${publisherPath(publisherId)}/keys/${segment(keyId)}`,
        { method: "DELETE" }
      );
      return body.publisherKey;
    },

    async listReleases(query) {
      return await request<PluginRegistryReleasePageDTO>(
        withQuery(`${BASE}/releases`, {
          reviewStatus: query?.reviewStatus,
          pluginId: query?.pluginId,
          limit: query?.limit,
          offset: query?.offset,
        })
      );
    },

    async approveRelease(releaseId: string, note?: string) {
      return await request<PluginReviewDecisionDTO>(
        `${BASE}/releases/${segment(releaseId)}/approve`,
        { method: "POST", body: reviewBody(note) }
      );
    },

    async rejectRelease(releaseId: string, note?: string) {
      return await request<PluginReviewDecisionDTO>(
        `${BASE}/releases/${segment(releaseId)}/reject`,
        { method: "POST", body: reviewBody(note) }
      );
    },

    async upgradeInstall(
      installId: string,
      input: UpgradePluginInstallRequest
    ) {
      const body = await request<{ pluginInstallation: PluginInstallationDTO }>(
        `${BASE}/installs/${segment(installId)}/upgrade`,
        { method: "POST", body: input }
      );
      return body.pluginInstallation;
    },

    async getUsage(period: string) {
      return await request<PluginRegistryUsageDTO>(
        withQuery(`${BASE}/usage`, { period })
      );
    },
  };
}
