import { useAdminApi } from "@/hooks/use-admin-api";
import type {
  CreatePluginPublisherRequest,
  PluginPublisherWithKeysDTO,
  PluginRegistryReleaseDTO,
  PluginRegistryReleasePageDTO,
  PluginRegistryReleaseQuery,
  PluginRegistryUsageDTO,
  UpgradePluginInstallRequest,
} from "@edgecart/contract";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

export type PublisherWithKeys = PluginPublisherWithKeysDTO;
export type RegistryRelease = PluginRegistryReleaseDTO;
export type CreatePublisherInput = CreatePluginPublisherRequest;
export type UpgradeInstallInput = UpgradePluginInstallRequest;
export type ReleaseQueueQuery = PluginRegistryReleaseQuery;

function currentPeriod(): string {
  return new Date().toISOString().slice(0, 7);
}

export function usePluginRegistryPublishers() {
  const { storeId, api } = useAdminApi();
  const { data, error, isLoading, refetch: mutate } = useQuery<
    PluginPublisherWithKeysDTO[]
  >({
    queryKey: ["plugin-registry-publishers", storeId ?? "none"],
    queryFn: () => api!.pluginRegistry.listPublishers(),
    enabled: Boolean(storeId && api),
  });
  return {
    publishers: data ?? [],
    error,
    isLoading,
    mutate,
  };
}

export function usePluginRegistryReleases(query: ReleaseQueueQuery) {
  const { storeId, api } = useAdminApi();
  const search = new URLSearchParams();
  search.set("limit", String(query.limit ?? 50));
  search.set("offset", String(query.offset ?? 0));
  if (query.reviewStatus) search.set("reviewStatus", query.reviewStatus);
  if (query.pluginId) search.set("pluginId", query.pluginId);
  const searchString = search.toString();

  const { data, error, isLoading, refetch: mutate } = useQuery<
    PluginRegistryReleasePageDTO
  >({
    queryKey: ["plugin-registry-releases", storeId ?? "none", searchString],
    queryFn: () => api!.pluginRegistry.listReleases(query),
    enabled: Boolean(storeId && api),
  });

  return {
    releases: data?.releases ?? [],
    count: data?.count ?? 0,
    error,
    isLoading,
    mutate,
  };
}

export function usePluginRegistryUsage(period: string) {
  const { storeId, api } = useAdminApi();
  const { data, error, isLoading, refetch: mutate } = useQuery<
    PluginRegistryUsageDTO
  >({
    queryKey: ["plugin-registry-usage", storeId ?? "none", period],
    queryFn: () => api!.pluginRegistry.getUsage(period),
    enabled: Boolean(storeId && api),
  });
  return { usage: data?.usage ?? [], error, isLoading, mutate };
}

/**
 * Mutations for the registry page. `api` is null until a store is selected;
 * every action throws a readable error in that state.
 */
export function usePluginRegistryActions() {
  const { api } = useAdminApi();

  return useMemo(() => {
    const requireRegistry = () => {
      if (!api) {
        throw new Error("Select a store first");
      }
      return api.pluginRegistry;
    };

    return {
      createPublisher(input: CreatePublisherInput) {
        return requireRegistry().createPublisher(input);
      },
      createPublisherKey(publisherId: string, name: string) {
        return requireRegistry().createPublisherKey(publisherId, name);
      },
      suspendPublisher(publisherId: string) {
        return requireRegistry().suspendPublisher(publisherId);
      },
      revokePublisherKey(publisherId: string, keyId: string) {
        return requireRegistry().revokePublisherKey(publisherId, keyId);
      },
      approveRelease(releaseId: string, note?: string) {
        return requireRegistry().approveRelease(releaseId, note);
      },
      rejectRelease(releaseId: string, note?: string) {
        return requireRegistry().rejectRelease(releaseId, note);
      },
      upgradeInstall(installId: string, input: UpgradeInstallInput) {
        return requireRegistry().upgradeInstall(installId, input);
      },
    };
  }, [api]);
}

export { currentPeriod };
