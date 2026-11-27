import { useAdminRequest } from "@/hooks/use-admin-orders";
import type { AdminRequest } from "@/lib/admin/api";
import type {
  PluginInstallationDTO,
  PluginPublisherDTO,
  PluginPublisherKeyDTO,
  PluginReleaseDTO,
  PluginReviewDTO,
  PluginUsageDTO,
} from "@edgecart/commerce";
import { useMemo } from "react";
import useSWR from "swr";

export interface PublisherWithKeys extends PluginPublisherDTO {
  keys: PluginPublisherKeyDTO[];
}

export interface AdminPublisherListResponse {
  publishers: PublisherWithKeys[];
}

export interface RegistryRelease extends PluginReleaseDTO {
  publisher: PluginPublisherDTO | null;
}

export interface AdminReleaseListResponse {
  releases: RegistryRelease[];
  count: number;
  limit: number;
  offset: number;
}

export interface AdminUsageResponse {
  period: string;
  usage: PluginUsageDTO[];
}

export interface ReviewDecisionResponse {
  release: PluginReleaseDTO;
  review: PluginReviewDTO;
}

export interface CreatePublisherInput {
  name: string;
  email?: string;
  homepage?: string;
  public_key: string;
}

export interface UpgradeInstallInput {
  release_id: string;
  trust_hash: string;
  granted_capabilities: string[];
}

function currentPeriod(): string {
  return new Date().toISOString().slice(0, 7);
}

export function usePluginRegistryPublishers() {
  const { storeId, request } = useAdminRequest();
  const { data, error, isLoading, mutate } =
    useSWR<AdminPublisherListResponse>(
      storeId ? ["plugin-registry-publishers", storeId] : null,
      () => request!<AdminPublisherListResponse>("/plugin-registry/publishers"),
      { revalidateOnFocus: false }
    );
  return {
    publishers: data?.publishers ?? [],
    error,
    isLoading,
    mutate,
  };
}

export interface ReleaseQueueQuery {
  reviewStatus?: string;
  pluginId?: string;
  limit?: number;
  offset?: number;
}

export function usePluginRegistryReleases(query: ReleaseQueueQuery) {
  const { storeId, request } = useAdminRequest();
  const search = new URLSearchParams();
  search.set("limit", String(query.limit ?? 50));
  search.set("offset", String(query.offset ?? 0));
  if (query.reviewStatus) search.set("review_status", query.reviewStatus);
  if (query.pluginId) search.set("plugin_id", query.pluginId);
  const searchString = search.toString();

  const { data, error, isLoading, mutate } =
    useSWR<AdminReleaseListResponse>(
      storeId ? ["plugin-registry-releases", storeId, searchString] : null,
      () =>
        request!<AdminReleaseListResponse>(
          `/plugin-registry/releases?${searchString}`
        ),
      { revalidateOnFocus: false }
    );

  return {
    releases: data?.releases ?? [],
    count: data?.count ?? 0,
    error,
    isLoading,
    mutate,
  };
}

export function usePluginRegistryUsage(period: string) {
  const { storeId, request } = useAdminRequest();
  const { data, error, isLoading, mutate } = useSWR<AdminUsageResponse>(
    storeId ? ["plugin-registry-usage", storeId, period] : null,
    () =>
      request!<AdminUsageResponse>(
        `/plugin-registry/usage?period=${encodeURIComponent(period)}`
      ),
    { revalidateOnFocus: false }
  );
  return { usage: data?.usage ?? [], error, isLoading, mutate };
}

/**
 * Mutations for the registry page. `request` is null until a store is
 * selected; every action throws a readable error in that state.
 */
export function usePluginRegistryActions() {
  const { request } = useAdminRequest();

  return useMemo(() => {
    const requireRequest = (): AdminRequest => {
      if (!request) throw new Error("Select a store first");
      return request;
    };

    return {
      createPublisher(input: CreatePublisherInput) {
        return requireRequest()<{ publisher: PluginPublisherDTO }>(
          "/plugin-registry/publishers",
          { method: "POST", body: input }
        );
      },
      createPublisherKey(publisherId: string, name: string) {
        return requireRequest()<{
          key: string;
          publisher_key: PluginPublisherKeyDTO;
        }>(`/plugin-registry/publishers/${publisherId}/keys`, {
          method: "POST",
          body: { name },
        });
      },
      suspendPublisher(publisherId: string) {
        return requireRequest()<{ publisher: PluginPublisherDTO }>(
          `/plugin-registry/publishers/${publisherId}`,
          { method: "DELETE" }
        );
      },
      revokePublisherKey(publisherId: string, keyId: string) {
        return requireRequest()<{ publisher_key: PluginPublisherKeyDTO }>(
          `/plugin-registry/publishers/${publisherId}/keys/${keyId}`,
          { method: "DELETE" }
        );
      },
      approveRelease(releaseId: string, note?: string) {
        return requireRequest()<ReviewDecisionResponse>(
          `/plugin-registry/releases/${releaseId}/approve`,
          { method: "POST", body: note ? { note } : {} }
        );
      },
      rejectRelease(releaseId: string, note?: string) {
        return requireRequest()<ReviewDecisionResponse>(
          `/plugin-registry/releases/${releaseId}/reject`,
          { method: "POST", body: note ? { note } : {} }
        );
      },
      yankRelease(releaseId: string) {
        return requireRequest()<{ release: PluginReleaseDTO }>(
          `/plugin-registry/releases/${releaseId}/yank`,
          { method: "POST", body: {} }
        );
      },
      reinstateRelease(releaseId: string) {
        return requireRequest()<{ release: PluginReleaseDTO }>(
          `/plugin-registry/releases/${releaseId}/reinstate`,
          { method: "POST", body: {} }
        );
      },
      upgradeInstall(installId: string, input: UpgradeInstallInput) {
        return requireRequest()<{ plugin_installation: PluginInstallationDTO }>(
          `/plugin-registry/installs/${installId}/upgrade`,
          { method: "POST", body: input }
        );
      },
    };
  }, [request]);
}

export { currentPeriod };
